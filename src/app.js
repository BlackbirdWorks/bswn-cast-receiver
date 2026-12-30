import { Gapless5 } from '@regosen/gapless-5';

// UI Element for Loading
export const loadingEl = document.createElement('div');
loadingEl.id = 'loading-text';

// Track the current network request so we can abort it if the user spams next/prev
let currentAbortController = null;
let desiredAutoplay = true;
let wakeLock = null;
let visibilityDisconnectHandler = null;

// Wake Lock: keep the screen on (works on some Cast devices/browsers).
// The browser releases the lock whenever the page is hidden and request() rejects while hidden,
// so re-acquire on visibilitychange rather than recursively inside the 'release' event.
async function keepAwake() {
    if (wakeLock || !('wakeLock' in navigator) || document.visibilityState === 'hidden') {
        return;
    }
    try {
        wakeLock = navigator.wakeLock.request('screen');
        wakeLock = await wakeLock;
        wakeLock.addEventListener('release', () => {
            wakeLock = null;
        });
    } catch {
        wakeLock = null;
    }
}

export const gaplessPlayer = new Gapless5({
    tracks: [],
    loop: true,
    singleMode: true,
    useWebAudio: true,
    useHTML5Audio: false
});
gaplessPlayer.tickMS = 10000;

export const getFallbackUrl = (filename) => {
    return `https://blackbirdworks.github.io/bswn-cast-receiver/assets/${filename}`;
};

const extractFilename = (url) => {
    const cleanUrl = url.split(/[?#]/)[0];
    return cleanUrl.substring(cleanUrl.lastIndexOf('/') + 1);
};

const getTargetAddressSpace = (url) =>
    /^https?:\/\/((?:[^/:]+\.)?localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::|\/|$)/i.test(url) ? 'loopback' : 'local';

const hideLoading = () => {
    loadingEl.style.display = 'none';
    loadingEl.textContent = '';
};

const loadAndPlayTrack = (url, autoplay = true) => {
    if (gaplessPlayer.getTrack() === url && gaplessPlayer.currentLength() > 0) {
        if (autoplay) {
            gaplessPlayer.play();
        } else {
            gaplessPlayer.pause();
        }
        hideLoading();
        return;
    }
    gaplessPlayer.removeAllTracks();
    gaplessPlayer.addTrack(url);
    if (autoplay) {
        gaplessPlayer.play();
    }
};

export const handleLoadRequest = async (request, dummyUrl) => {
    if (!request || !request.media) {
        console.error('[BSWN] Invalid LOAD request — aborting');
        return null;
    }

    // Media3 puts the URI in contentId (and possibly contentUrl for newer SDK versions)
    let url = request.media.contentUrl || request.media.contentId;
    const trackName = (request.media.metadata && request.media.metadata.title) || '';

    console.log('[BSWN] LOAD intercepted');
    console.log('[BSWN]   contentId:  ' + request.media.contentId);
    console.log('[BSWN]   contentUrl: ' + request.media.contentUrl);
    console.log('[BSWN]   resolved:   ' + url);
    console.log('[BSWN]   title:      ' + trackName);

    if (!url) {
        console.error('[BSWN] No URL in LOAD request — aborting');
        return null; // Reject the LOAD
    }

    const isLocalUrl = /\/audio\//.test(url);
    const fallbackUrl = isLocalUrl ? getFallbackUrl(extractFilename(url)) : null;
    const loadedTrack = gaplessPlayer.currentLength() > 0 ? gaplessPlayer.getTrack() : '';
    const alreadyDecodedUrl =
        loadedTrack && (loadedTrack === url || (fallbackUrl && loadedTrack === fallbackUrl))
            ? loadedTrack
            : null;

    if (alreadyDecodedUrl) {
        if (currentAbortController) {
            currentAbortController.abort();
        }
        currentAbortController = null;
        url = alreadyDecodedUrl;
    } else {
        loadingEl.textContent = `Loading ${trackName || 'Audio'}...`;
        loadingEl.style.display = 'block';

        // Abort any pending fetch request to prevent network congestion
        if (currentAbortController) {
            currentAbortController.abort();
        }
        const abortController = new AbortController();
        currentAbortController = abortController;

        // Hybrid Fallback: If this is a local phone URL, check if the phone is actually reachable.
        if (isLocalUrl) {
            const timeoutId = setTimeout(() => abortController.abort(), 2000);
            try {
                const testResponse = await fetch(url, {
                    method: 'HEAD',
                    signal: abortController.signal,
                    targetAddressSpace: getTargetAddressSpace(url)
                });
                if (!testResponse.ok) throw new Error(`HTTP ${testResponse.status}`);
                console.log(`[BSWN] Local server is reachable! Using local network.`);
            } catch (e) {
                if (e.name === 'AbortError' && abortController !== currentAbortController) {
                    console.log(`[BSWN] Load request superseded by newer request. Aborting.`);
                } else {
                    console.warn(`[BSWN] Local server unreachable (network/CORS/timeout). Using fallback:`, e.message);
                    url = fallbackUrl;
                }
            } finally {
                clearTimeout(timeoutId);
            }
        }

        // If a newer LOAD request came in while we were testing the network, abort this one
        if (abortController !== currentAbortController) {
            return null;
        }
        currentAbortController = null;
    }

    const isAudioOnly = request.media.contentType && request.media.contentType.startsWith('audio/');
    const finalDummyUrl = isAudioOnly ? 'assets/dummy.mp3' : (dummyUrl || 'assets/dummy-v2.mp4');

    // Pass the lightweight dummy media to CAF to save memory, while Gapless5 handles the real audio
    request.media.contentId = finalDummyUrl;
    request.media.contentUrl = finalDummyUrl;
    request.media.contentType = isAudioOnly ? 'audio/mp3' : 'video/mp4';

    console.log(`[BSWN] Final playback URL (Gapless5): ${url}. Dummy for CAF: ${finalDummyUrl}`);

    // Let Gapless5 handle the actual gapless Web Audio playback
    desiredAutoplay = request.autoplay !== false;
    loadAndPlayTrack(url, desiredAutoplay);

    const el = document.getElementById('stealth-audio-player');
    if (el) {
      el.loop = true;
      el.volume = 0; // Mute the CAF element
    }

    // Also set repeatMode on the request so CAF tracks it correctly
    if (typeof cast !== 'undefined' && cast.framework && cast.framework.messages) {
        request.media.streamType = cast.framework.messages.StreamType.BUFFERED;
    }

    return request;
};

// Initialize the app
export const initApp = () => {
    document.body.appendChild(loadingEl);

    gaplessPlayer.onplay = hideLoading;
    gaplessPlayer.onload = hideLoading;

    const ctx = gaplessPlayer.context;
    if (ctx && typeof ctx.decodeAudioData === 'function' && !ctx._bswnDecodeWrapped) {
        const originalDecode = ctx.decodeAudioData.bind(ctx);
        ctx.decodeAudioData = (...args) => {
            const trackAtDecodeStart = gaplessPlayer.getTrack();
            return originalDecode(...args).catch((err) => {
                if (gaplessPlayer.getTrack() === trackAtDecodeStart) {
                    gaplessPlayer.onerror(trackAtDecodeStart, err);
                }
                return new Promise(() => {});
            });
        };
        ctx._bswnDecodeWrapped = true;
    }

    gaplessPlayer.onerror = (audioPath, error) => {
        console.error('[BSWN] Gapless5 playback error:', audioPath, error);
        if (audioPath && /\/audio\//.test(audioPath)) {
            const fallbackUrl = getFallbackUrl(extractFilename(audioPath));
            console.warn('[BSWN] Retrying failed local track with fallback:', fallbackUrl);
            loadAndPlayTrack(fallbackUrl, desiredAutoplay);
            return;
        }
        hideLoading();
    };

    const isAndroidTV = navigator.userAgent.includes('Android') || navigator.userAgent.includes('BRAVIA');

    // Dynamically insert players if they do not exist
    let stealthPlayer = document.getElementById('stealth-audio-player');
    if (!stealthPlayer) {
        if (isAndroidTV) {
            stealthPlayer = document.createElement('video');
            stealthPlayer.style.cssText = 'opacity:0; position:absolute; top:0; left:0; width:1px; height:1px; pointer-events:none;';
        } else {
            stealthPlayer = document.createElement('audio');
            stealthPlayer.style.display = 'none';
        }
        stealthPlayer.id = 'stealth-audio-player';
        stealthPlayer.preload = 'auto';
        document.body.appendChild(stealthPlayer);
    }

    let dummyVideo = document.getElementById('dummy-video');
    if (isAndroidTV && !dummyVideo) {
        dummyVideo = document.createElement('video');
        dummyVideo.id = 'dummy-video';
        dummyVideo.autoplay = true;
        dummyVideo.loop = true;
        dummyVideo.muted = true;
        dummyVideo.playsInline = true;
        dummyVideo.style.display = 'none';
        dummyVideo.src = 'assets/dummy-v2.mp4';
        document.body.appendChild(dummyVideo);
    }

    if (typeof cast !== 'undefined' && cast.framework) {
        const context = cast.framework.CastReceiverContext.getInstance();
        const playerManager = context.getPlayerManager();

        // CRITICAL: Set media element FIRST before any interceptors or context.start().
        if (stealthPlayer) {
            playerManager.setMediaElement(stealthPlayer);
        }

        // Sync CAF play/pause/stop state with Gapless5 safely via PAUSE, PLAYING, and REQUEST_STOP events
        playerManager.addEventListener(
            cast.framework.events.EventType.PAUSE,
            () => {
                console.log('[BSWN] CAF state PAUSED, pausing Gapless5');
                desiredAutoplay = false;
                gaplessPlayer.pause();
                hideLoading();
            }
        );

        playerManager.addEventListener(
            cast.framework.events.EventType.PLAYING,
            () => {
                desiredAutoplay = true;
                if (gaplessPlayer.isPlaying()) {
                    return;
                }
                console.log('[BSWN] CAF state PLAYING, playing Gapless5');
                gaplessPlayer.play();
            }
        );

        playerManager.addEventListener(
            cast.framework.events.EventType.REQUEST_STOP,
            () => {
                console.log('[BSWN] CAF state STOPPED, stopping Gapless5');
                desiredAutoplay = false;
                gaplessPlayer.stop();
                hideLoading();
            }
        );

        playerManager.setMessageInterceptor(
            cast.framework.messages.MessageType.LOAD,
            (request) => {
                const dummyVideo = document.getElementById('dummy-video');
                const dummyUrl = dummyVideo ? dummyVideo.src : '';
                return handleLoadRequest(request, dummyUrl);
            }
        );

        // When the player actually starts playing, re-enforce loop
        playerManager.addEventListener(
            cast.framework.events.EventType.MEDIA_STATUS,
            () => {
                const el = document.getElementById('stealth-audio-player');
                if (el && !el.loop) {
                    el.loop = true;
                    console.log('[BSWN] Re-enforced loop=true on media element');
                }
            }
        );

        // Prevent the receiver ever going idle (would disconnect after 5 min of silence)
        const options = new cast.framework.CastReceiverOptions();
        options.disableIdleTimeout = true;
        context.start(options);

        // Handle TV visibility and standby changes properly using Cast SDK events
        context.addEventListener(
            cast.framework.system.EventType.VISIBILITY_CHANGED,
            (event) => {
                console.log('[BSWN] App visibility changed. isVisible:', event.isVisible);
                if (!event.isVisible) {
                    gaplessPlayer.pause();
                    playerManager.pause();
                }
            }
        );

        // Fallback for Android TV OS backgrounding (Home button)
        if (visibilityDisconnectHandler) {
            document.removeEventListener('visibilitychange', visibilityDisconnectHandler);
        }
        visibilityDisconnectHandler = () => {
            console.log('[BSWN] Document visibility changed. hidden:', document.hidden);
            if (document.hidden) {
                // User explicitly requested to disconnect the cast entirely if the app is backgrounded
                gaplessPlayer.pause();
                context.stop();
            }
        };
        document.addEventListener('visibilitychange', visibilityDisconnectHandler);
    }

    document.removeEventListener('visibilitychange', keepAwake);
    document.addEventListener('visibilitychange', keepAwake);
    keepAwake();
};

// Auto-init if we are in the browser
if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', initApp, { once: true });
}
