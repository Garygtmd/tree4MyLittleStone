/**
 * 本地音乐。打开页面就尝试播放并循环。
 * 曲目来自 audio/current.json，由上传页写入。
 * 浏览器拦住时，第一次点击、触摸或按键再开始播放。
 * 页面上不再放播放按钮。
 * 不碰照片、旋转、手势和猫。
 */
const audio = document.getElementById('sample-music');

if (audio) {
    audio.loop = true;
    audio.autoplay = true;

    let unlockArmed = false;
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

    function startFromGesture() {
        if (!audio.getAttribute('src')) return;
        const playPromise = audio.play();
        if (playPromise && typeof playPromise.then === 'function') {
            playPromise.then(() => {
                disarmUnlock();
            }).catch((err) => {
                console.error('[scene] 音乐没能开始播放', err);
            });
            return;
        }
        if (!audio.paused) disarmUnlock();
    }

    function onUnlock() {
        if (!audio.paused) {
            disarmUnlock();
            return;
        }
        startFromGesture();
    }

    audio.addEventListener('play', () => {
        disarmUnlock();
    });

    async function boot() {
        try {
            const res = await fetch('./audio/current.json', { cache: 'no-cache' });
            if (res.ok) {
                const data = await res.json();
                if (data && typeof data.src === 'string' && data.src) {
                    audio.src = data.src;
                }
            }
        } catch (err) {
            console.info('[scene] 还没有可播放的音乐', err);
        }

        if (!audio.getAttribute('src')) return;

        const bootPlay = audio.play();
        if (bootPlay && typeof bootPlay.then === 'function') {
            bootPlay.then(() => {
                disarmUnlock();
            }).catch(() => {
                armUnlock();
            });
        } else if (audio.paused) {
            armUnlock();
        }
    }

    boot();
}
