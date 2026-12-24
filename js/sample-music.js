/**
 * 本地音乐。先把整首下载完，再开始循环播放。
 * 曲目来自 audio/current.json，由上传页写入。
 * 树页等教程「开始」后再播；果果页仍等第一次点击。
 * 页面上不再放播放按钮。
 * 不碰照片、旋转、手势和猫。
 */
const audio = document.getElementById('sample-music');

function setLoaderText(text) {
    const el = document.querySelector('#loader .loader-text');
    if (el) el.textContent = text;
}

function setLoaderProgress(ratio) {
    const fill = document.getElementById('loader-bar-fill');
    if (!fill) return;
    const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    fill.style.width = pct + '%';
}

function markMusicReady() {
    if (window.__treeMusicReady) return;
    window.__treeMusicReady = true;
    window.dispatchEvent(new Event('tree-music-ready'));
}

function downloadWithProgress(src) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', src);
        xhr.responseType = 'blob';
        xhr.onprogress = (event) => {
            if (!event.lengthComputable || !event.total) return;
            setLoaderProgress(event.loaded / event.total);
            setLoaderText('正在准备音乐 ' + Math.round((event.loaded / event.total) * 100) + '%');
        };
        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                setLoaderProgress(1);
                resolve(xhr.response);
                return;
            }
            reject(new Error('audio http ' + xhr.status));
        };
        xhr.onerror = () => reject(new Error('audio network error'));
        xhr.send();
    });
}

if (audio) {
    audio.loop = true;
    audio.autoplay = false;
    audio.preload = 'auto';

    const isTreePage = document.body?.dataset?.page === 'tree';
    let unlockArmed = false;
    let userUnlocked = false;
    let readyToPlay = false;
    let objectUrl = null;
    const unlockEvents = ['pointerdown', 'click', 'touchstart', 'keydown'];

    function disarmUnlock() {
        if (!unlockArmed) return;
        unlockArmed = false;
        for (const type of unlockEvents) {
            document.removeEventListener(type, onUnlock, true);
        }
    }

    function armUnlock() {
        if (unlockArmed) return;
        unlockArmed = true;
        for (const type of unlockEvents) {
            document.addEventListener(type, onUnlock, { capture: true, passive: true });
        }
    }

    function startPlayback() {
        if (!readyToPlay) return;
        const playPromise = audio.play();
        if (playPromise && typeof playPromise.then === 'function') {
            playPromise.then(() => {
                disarmUnlock();
            }).catch((err) => {
                console.info('[scene] 音乐还在等一次点击后再播放', err);
                armUnlock();
            });
            return;
        }
        if (!audio.paused) disarmUnlock();
    }

    function onUnlock() {
        userUnlocked = true;
        if (!audio.paused) {
            disarmUnlock();
            return;
        }
        startPlayback();
    }

    function onExperienceStart() {
        userUnlocked = true;
        startPlayback();
    }

    function waitUntilFullyLoaded() {
        if (audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            return Promise.resolve();
        }
        return new Promise((resolve, reject) => {
            let settled = false;
            let timer = null;
            const finish = (fn, arg) => {
                if (settled) return;
                settled = true;
                cleanup();
                fn(arg);
            };
            const onReady = () => finish(resolve);
            const onError = () => finish(reject, audio.error || new Error('audio load failed'));
            const cleanup = () => {
                audio.removeEventListener('canplaythrough', onReady);
                audio.removeEventListener('canplay', onReady);
                audio.removeEventListener('loadeddata', onReady);
                audio.removeEventListener('error', onError);
                clearTimeout(timer);
            };
            audio.addEventListener('canplaythrough', onReady);
            audio.addEventListener('canplay', onReady);
            audio.addEventListener('loadeddata', onReady);
            audio.addEventListener('error', onError);
            if (audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
                finish(resolve);
                return;
            }
            timer = setTimeout(() => {
                // 文件已经下载完。解码事件如果错过，也不要一直卡住开始按钮。
                finish(resolve);
            }, 12000);
        });
    }

    audio.addEventListener('play', () => {
        disarmUnlock();
    });

    async function resolveSrc() {
        try {
            const res = await fetch('./audio/current.json', { cache: 'no-cache' });
            if (!res.ok) return '';
            const data = await res.json();
            return data && typeof data.src === 'string' ? data.src : '';
        } catch (err) {
            console.info('[scene] 还没有可播放的音乐', err);
            return '';
        }
    }

    async function boot() {
        if (isTreePage) {
            window.addEventListener('tree-experience-start', onExperienceStart);
            setLoaderText('正在准备音乐');
            setLoaderProgress(0);
        } else {
            armUnlock();
        }

        const src = await resolveSrc();
        if (!src) {
            markMusicReady();
            return;
        }

        try {
            const blob = await downloadWithProgress(src);
            objectUrl = URL.createObjectURL(blob);
            audio.src = objectUrl;
        } catch (err) {
            console.warn('[scene] 整首下载失败，改回直接加载', err);
            audio.src = src;
        }

        setLoaderText('正在解码音乐');
        audio.load();
        try {
            await waitUntilFullyLoaded();
        } catch (err) {
            console.error('[scene] 音乐没能加载完', err);
            markMusicReady();
            return;
        }

        readyToPlay = true;
        markMusicReady();
        if (userUnlocked) startPlayback();
        else if (!isTreePage) {
            startPlayback();
            if (audio.paused) armUnlock();
        }
    }

    boot();

    window.addEventListener('pagehide', () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
    });
} else {
    markMusicReady();
}
