// ============================================================
// js/features/wallpaper_rotation.js
// 文件夹壁纸轮换：选一个本地文件夹，按设定间隔自动换壁纸。
//
// 图片文件存在浏览器 IndexedDB 里（不是设置 JSON，避免把设置文件撑爆）：
//   - 选文件夹时把图片 Blob 一次性存进 IndexedDB；
//   - 每次只给当前一张图创建 blobURL，换图后延迟释放旧的；
//   - 刷新页面后从 IndexedDB 取回，继续按上次的序号轮换。
//
// 注意：图片只保存在当前浏览器里，换电脑 / 清浏览器数据后需要重新选择文件夹。
// ============================================================

window.App = window.App || {};

window.App.WallpaperRotation = {
    DB_NAME: 'eclassWallpaperRotation',
    DB_VERSION: 1,
    STORE: 'files',
    MAX_FILES: 300,
    MIN_INTERVAL: 5,
    MAX_INTERVAL: 86400,

    _inited: false,
    _records: [],
    _currentUrl: '',
    _currentIndex: -1,
    _timer: null,
    _timerInterval: 0,
    _dbPromise: null,
    _busy: false,

    // ----------------------------------------------------------
    // 生命周期
    // ----------------------------------------------------------

    init() {
        if (this._inited) return;
        this._inited = true;

        this.bindUI();

        this.load().then(records => {
            this._records = records || [];

            const data = window.App.ThemeWallpaper.get();
            const rotation = data.rotation;

            // 浏览器数据被清过时，别让开关停在「已开启」却一张图都没有
            if (!this._records.length && rotation.enabled) {
                rotation.enabled = false;
                window.App.ThemeWallpaper.save(data);
            }

            if (data.enabled && rotation.enabled && this._records.length) {
                const index = this.clampIndex(rotation.index);
                this.show(index, { persist: false });
            } else {
                this.refreshUI();
            }
        }).catch(err => {
            console.warn('[WallpaperRotation] 读取本地图片失败：', err);
            this.refreshUI();
        });
    },

    clampIndex(value) {
        const count = this._records.length;
        if (!count) return 0;
        const n = Math.floor(Number(value) || 0);
        return Math.max(0, Math.min(count - 1, n));
    },

    // ----------------------------------------------------------
    // 显示与计时
    // ----------------------------------------------------------

    show(index, options) {
        if (!this._records.length) return false;

        const idx = this.clampIndex(index);
        const record = this._records[idx];
        if (!record || !record.blob) return false;

        const url = URL.createObjectURL(record.blob);
        const old = this._currentUrl;

        this._currentUrl = url;
        this._currentIndex = idx;

        window.App.ThemeWallpaper.setRotationImage(url, record.name);
        window.App.ThemeWallpaperUI?.refresh?.();

        if (old && old !== url) {
            // 等新图真正解码、自动主题取完样之后再释放旧地址
            setTimeout(() => {
                try { URL.revokeObjectURL(old); } catch (e) { /* ignore */ }
            }, 12000);
        }

        if (!options || options.persist !== false) {
            const data = window.App.ThemeWallpaper.get();
            data.rotation.index = idx;
            window.App.ThemeWallpaper.save(data);
        }

        this.refreshUI();
        return true;
    },

    advance() {
        if (!this._records.length) return;

        const next = (this._currentIndex + 1) % this._records.length;
        this.show(next);
    },

    start() {
        const data = window.App.ThemeWallpaper.get();
        const interval = Math.max(this.MIN_INTERVAL,
            Math.min(this.MAX_INTERVAL, Number(data.rotation.interval) || 300));

        if (this._timer && this._timerInterval === interval) return;

        this.stop();
        this._timerInterval = interval;

        const tick = () => {
            this._timer = setTimeout(() => {
                this._timer = null;
                try {
                    if (!this.isActive()) {
                        this.stop();
                        return;
                    }
                    this.advance();
                } catch (err) {
                    console.warn('[WallpaperRotation] 轮换失败：', err);
                }
                if (this.isActive()) this.start();
            }, interval * 1000);
        };

        tick();
    },

    stop() {
        if (this._timer) {
            clearTimeout(this._timer);
            this._timer = null;
        }
        this._timerInterval = 0;
    },

    isActive() {
        const data = window.App.ThemeWallpaper.get();
        return !!(data.enabled && data.rotation && data.rotation.enabled && this._records.length);
    },

    // ThemeWallpaper.apply() 每次变化都会调用：只负责起停计时器
    sync() {
        if (!this._inited) return;

        if (this.isActive()) {
            if (!this._currentUrl && this._records.length) {
                this.show(this.clampIndex(window.App.ThemeWallpaper.get().rotation.index),
                    { persist: false });
                return;
            }
            this.start();
        } else {
            this.stop();
        }

        this.refreshUI();
    },

    setEnabled(on) {
        const data = window.App.ThemeWallpaper.get();

        if (on && !this._records.length) {
            this.setStatus('请先选择一个图片文件夹');
            return false;
        }

        data.rotation.enabled = !!on;
        if (on) data.enabled = true;

        window.App.ThemeWallpaper.save(data);
        window.App.ThemeWallpaper.apply();

        if (on && !this._currentUrl) {
            this.show(this.clampIndex(data.rotation.index), { persist: false });
        }

        this.refreshUI();
        return true;
    },

    setIntervalSeconds(value) {
        const seconds = Math.max(this.MIN_INTERVAL,
            Math.min(this.MAX_INTERVAL, Math.round(Number(value) || 300)));

        const data = window.App.ThemeWallpaper.get();
        data.rotation.interval = seconds;
        window.App.ThemeWallpaper.save(data);

        this.stop();
        if (this.isActive()) this.start();
        this.refreshUI();
        return seconds;
    },

    // ----------------------------------------------------------
    // 选择文件夹
    // ----------------------------------------------------------

    async selectFolder(fileList) {
        if (this._busy) return;

        const files = Array.from(fileList || []).filter(file => {
            if (!file || !file.size) return false;
            if (/^image\//i.test(file.type || '')) return true;
            return /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name || '');
        }).sort((a, b) => {
            const pa = a.webkitRelativePath || a.name || '';
            const pb = b.webkitRelativePath || b.name || '';
            return pa.localeCompare(pb, 'zh-CN', { numeric: true, sensitivity: 'base' });
        });

        if (!files.length) {
            this.setStatus('这个文件夹里没有找到图片');
            return;
        }

        if (files.length > this.MAX_FILES) {
            files.length = this.MAX_FILES;
        }

        const folder = String(
            (files[0].webkitRelativePath || '').split('/')[0] || '已选文件夹'
        );

        this._busy = true;
        this.setStatus('正在保存图片…');

        try {
            await this.saveFiles(files);

            this._records = files.map((file, index) => ({
                order: index,
                name: file.name,
                type: file.type,
                blob: file
            }));

            const data = window.App.ThemeWallpaper.get();
            data.enabled = true;
            data.rotation.enabled = true;
            data.rotation.folder = folder;
            data.rotation.count = this._records.length;
            data.rotation.index = 0;
            window.App.ThemeWallpaper.save(data);

            this._currentIndex = -1;
            this.show(0, { persist: false });
            this.start();

            this._busy = false;
            this.refreshUI();
        } catch (err) {
            console.error('[WallpaperRotation] 保存图片失败：', err);
            this._busy = false;
            this.setStatus('图片保存失败：浏览器存储空间可能不足');
        } finally {
            this._busy = false;
        }
    },

    // ----------------------------------------------------------
    // IndexedDB
    // ----------------------------------------------------------

    openDB() {
        if (this._dbPromise) return this._dbPromise;

        this._dbPromise = new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') {
                reject(new Error('当前浏览器不支持 IndexedDB'));
                return;
            }

            const req = indexedDB.open(this.DB_NAME, this.DB_VERSION);

            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(this.STORE)) {
                    db.createObjectStore(this.STORE, { keyPath: 'order' });
                }
            };

            req.onsuccess = () => resolve(req.result);
            req.onerror = () => {
                this._dbPromise = null;
                reject(req.error || new Error('IndexedDB 打开失败'));
            };
        });

        return this._dbPromise;
    },

    async saveFiles(files) {
        const db = await this.openDB();

        await new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE, 'readwrite');
            const store = tx.objectStore(this.STORE);

            store.clear();

            files.forEach((file, index) => {
                store.put({
                    order: index,
                    name: file.name,
                    type: file.type,
                    blob: file
                });
            });

            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error || new Error('写入失败'));
            tx.onabort = () => reject(tx.error || new Error('写入被中断'));
        });
    },

    async load() {
        const db = await this.openDB();

        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE, 'readonly');
            const store = tx.objectStore(this.STORE);
            const req = store.getAll();

            req.onsuccess = () => {
                const list = Array.isArray(req.result) ? req.result : [];
                list.sort((a, b) => Number(a.order) - Number(b.order));
                resolve(list.filter(item => item && item.blob));
            };
            req.onerror = () => reject(req.error || new Error('读取失败'));
        });
    },

    // ----------------------------------------------------------
    // UI
    // ----------------------------------------------------------

    bindUI() {
        const input = document.getElementById('wallpaperFolderInput');

        document.getElementById('wallpaperRotationSwitch')?.addEventListener('change', e => {
            const ok = this.setEnabled(e.target.checked);
            if (!ok) e.target.checked = false;
        });

        document.getElementById('wallpaperFolderBtn')?.addEventListener('click', () => {
            input?.click();
        });

        input?.addEventListener('change', async e => {
            const files = e.target.files;
            try {
                await this.selectFolder(files);
            } finally {
                e.target.value = '';
            }
        });

        document.getElementById('wallpaperNextBtn')?.addEventListener('click', () => {
            if (!this._records.length) return;
            this.advance();
            if (this.isActive()) this.start();
        });

        this.bindInterval();
        this.bindPresets();
    },

    bindInterval() {
        const range = document.getElementById('wallpaperRotationInterval');
        const number = document.getElementById('wallpaperRotationIntervalValue');

        const apply = value => {
            const seconds = this.setIntervalSeconds(value);
            if (range && Number(range.value) !== seconds) range.value = seconds;
            if (number && Number(number.value) !== seconds) number.value = seconds;
        };

        [range, number].forEach(el => {
            if (!el) return;
            // 数字框只在失焦 / 回车时生效，避免输入 300 的过程中被反复夹到最小值
            if (el === number) {
                el.addEventListener('change', e => apply(e.target.value));
            } else {
                el.addEventListener('input', e => apply(e.target.value));
                el.addEventListener('change', e => apply(e.target.value));
            }
        });
    },

    bindPresets() {
        document.querySelectorAll('[data-wallpaper-interval]').forEach(btn => {
            btn.addEventListener('click', () => {
                const seconds = Number(btn.dataset.wallpaperInterval);
                const range = document.getElementById('wallpaperRotationInterval');
                const number = document.getElementById('wallpaperRotationIntervalValue');
                if (range) range.value = seconds;
                if (number) number.value = seconds;
                this.setIntervalSeconds(seconds);
            });
        });
    },

    refreshUI() {
        const data = window.App.ThemeWallpaper.get();
        const rotation = data.rotation;
        const count = this._records.length;

        const toggle = document.getElementById('wallpaperRotationSwitch');
        if (toggle) toggle.checked = !!rotation.enabled;

        const range = document.getElementById('wallpaperRotationInterval');
        if (range && Number(range.value) !== Number(rotation.interval)) {
            range.value = rotation.interval;
        }

        const number = document.getElementById('wallpaperRotationIntervalValue');
        if (number && Number(number.value) !== Number(rotation.interval)) {
            number.value = rotation.interval;
        }

        const nextBtn = document.getElementById('wallpaperNextBtn');
        if (nextBtn) nextBtn.disabled = !count;

        const folderBtn = document.getElementById('wallpaperFolderBtn');
        if (folderBtn) folderBtn.textContent = count ? '重新选择文件夹' : '选择文件夹';

        if (this._busy) return;

        if (!count) {
            this.setStatus('还没选择文件夹。图片只保存在这台电脑的浏览器里。');
        } else {
            const current = this._records[this._currentIndex];
            const name = current ? current.name : '';
            this.setStatus(
                `「${rotation.folder || '已选文件夹'}」· ${count} 张` +
                (rotation.enabled ? ` · 每 ${this.formatInterval(rotation.interval)}轮换` : ' · 轮换已关闭') +
                (name ? ` · 当前：${name}` : '')
            );
        }
    },

    setStatus(text) {
        const el = document.getElementById('wallpaperRotationStatus');
        if (el) el.textContent = text;
    },

    formatInterval(seconds) {
        const value = Math.max(1, Math.round(Number(seconds) || 0));
        if (value < 60) return value + ' 秒';
        if (value % 3600 === 0) return (value / 3600) + ' 小时';
        if (value % 60 === 0) return (value / 60) + ' 分钟';
        return value + ' 秒';
    }
};
