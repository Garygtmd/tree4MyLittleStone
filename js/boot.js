/**
 * 经典脚本启动器。iOS 16.4 以前不支持 import maps，
 * 页面里的 import 'three' 会直接失败，圣诞树出不来。
 * 新系统走原生 import map；旧系统再加载垫片。垫片失败时给出明确原因。
 */
(function () {
    var IMPORT_MAP = {
        imports: {
            three: 'https://fastly.jsdelivr.net/npm/three@0.160.0/build/three.module.js',
            'three/addons/': 'https://fastly.jsdelivr.net/npm/three@0.160.0/examples/jsm/',
            '@mediapipe/tasks-vision': 'https://fastly.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/+esm'
        }
    };
    var SHIM_URL = 'https://fastly.jsdelivr.net/npm/es-module-shims@1.10.0/dist/es-module-shims.js';
    var MAIN_SRC = 'js/main.js?v=load6';
    var MUSIC_SRC = 'js/sample-music.js?v=load6';

    function setLoaderText(text) {
        var el = document.querySelector('#loader .loader-text');
        if (el) el.textContent = text;
    }

    function showBootError(message) {
        setLoaderText(message);
        var fill = document.getElementById('loader-bar-fill');
        if (fill) fill.style.width = '0%';
        var loader = document.getElementById('loader');
        if (loader) {
            loader.style.opacity = '1';
            loader.style.pointerEvents = 'auto';
        }
        console.error('[tree] ' + message);
    }

    function supportsImportMap() {
        return !!(window.HTMLScriptElement && HTMLScriptElement.supports && HTMLScriptElement.supports('importmap'));
    }

    function hasWebGL() {
        try {
            var canvas = document.createElement('canvas');
            return !!(canvas.getContext('webgl') || canvas.getContext('experimental-webgl'));
        } catch (err) {
            return false;
        }
    }

    function addScript(attrs) {
        var script = document.createElement('script');
        Object.keys(attrs).forEach(function (key) {
            if (key === 'text') script.textContent = attrs[key];
            else script.setAttribute(key, attrs[key]);
        });
        document.head.appendChild(script);
        return script;
    }

    function loadModules() {
        addScript({ type: 'importmap', text: JSON.stringify(IMPORT_MAP) });
        addScript({ type: 'module', src: MAIN_SRC });
        addScript({ type: 'module', src: MUSIC_SRC });
    }

    function loadShimThenModules() {
        setLoaderText('正在兼容当前系统…');
        var script = document.createElement('script');
        script.src = SHIM_URL;
        script.async = false;
        script.onload = function () {
            loadModules();
        };
        script.onerror = function () {
            showBootError('当前系统不支持 Import Maps，兼容脚本也没能加载。请升级到 iOS 16.4 或更新后再打开。');
        };
        document.head.appendChild(script);
    }

    if (!hasWebGL()) {
        showBootError('当前浏览器不支持 WebGL，圣诞树无法显示。');
        return;
    }

    if (!supportsImportMap()) {
        loadShimThenModules();
        return;
    }

    loadModules();
})();
