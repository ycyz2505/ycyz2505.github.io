// ============================================================
// js/features/pain_wall.js
// 痛墙：班级电子涂鸦墙
//
//   - 一屏 1920×1080 的软木板墙面，完全匿名；
//   - 画笔 / 荧光笔 / 粉笔 / 蜡笔 / 喷漆 / 毛笔，支持自定笔刷文件；
//   - 便签也是手写的：先贴一张便签纸，再用画笔在上面写；
//   - 所有内容以 action 追加保存在 data/painWall.json；
//   - 固定画布 + 增量绘制，避免整墙每帧重绘。
//
// 入口：设置 → 更多功能 → 痛墙。
// ============================================================

window.App = window.App || {};

(function () {
    'use strict';

    var App = window.App;

    var DESIGN_W = 1920;
    var DESIGN_H = 1080;
    var MAX_ACTIONS = 600;
    var MAX_POINTS = 320;
    var MAX_NOTES = 48;
    var MAX_CUSTOM_BRUSHES = 20;
    var UNDO_LIMIT = 30;
    var MAX_IMPORT_BYTES = 1024 * 1024;
    var MAX_TIP_CHARS = 512 * 1024;

    var DB_NAME = 'eclassPainWallBrushes';
    var DB_VERSION = 1;
    var DB_STORE = 'brushes';
    var PREFS_KEY = 'painwall_tool_prefs';

    var COLORS = [
        '#1f2328', '#ffffff', '#e5484d', '#f08c00', '#f5c518', '#3fa34d',
        '#00a6a6', '#2b79cc', '#7e57c2', '#e57399', '#8a5a33', '#7a7f87'
    ];

    var NOTE_PAPERS = [
        { id: 'cream', bg: '#f7edc4', edge: '#e3d49b', tape: 'rgba(255,255,255,.55)' },
        { id: 'pink', bg: '#f6d6df', edge: '#e7bcc9', tape: 'rgba(255,255,255,.58)' },
        { id: 'blue', bg: '#d8e8f4', edge: '#bdd3e4', tape: 'rgba(255,255,255,.55)' },
        { id: 'green', bg: '#dcefd5', edge: '#c4dfba', tape: 'rgba(255,255,255,.55)' }
    ];

    var BUILTIN_BRUSHES = [
        { id: 'pen', name: '圆珠笔', engine: 'pen', size: 6, opacity: 1 },
        { id: 'marker', name: '马克笔', engine: 'marker', size: 16, opacity: .55 },
        { id: 'highlighter', name: '荧光笔', engine: 'highlighter', size: 28, opacity: .24 },
        { id: 'chalk', name: '粉笔', engine: 'chalk', size: 14, opacity: .85 },
        { id: 'crayon', name: '蜡笔', engine: 'crayon', size: 12, opacity: .82 },
        { id: 'spray', name: '喷漆', engine: 'spray', size: 24, opacity: .55 },
        { id: 'ink', name: '毛笔', engine: 'ink', size: 18, opacity: .95 }
    ];

    function clamp(v, lo, hi) {
        return Math.min(hi, Math.max(lo, v));
    }

    function randId(prefix) {
        return (prefix || 'a_') + Date.now().toString(36) + '_' +
            Math.random().toString(36).slice(2, 7);
    }

    function makeRng(seed) {
        var s = (Number(seed) || 1) >>> 0;
        return function () {
            s = (s * 1664525 + 1013904223) >>> 0;
            return s / 4294967296;
        };
    }

    function distToSegment(px, py, x1, y1, x2, y2) {
        var dx = x2 - x1;
        var dy = y2 - y1;
        if (!dx && !dy) return Math.hypot(px - x1, py - y1);
        var t = ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy);
        t = Math.max(0, Math.min(1, t));
        return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
    }

    function isHexColor(value) {
        return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
    }

    function readFileText(file) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onerror = function () { reject(new Error('文件读取失败')); };
            reader.onload = function () { resolve(String(reader.result || '')); };
            reader.readAsText(file);
        });
    }

    function readFileDataUrl(file) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onerror = function () { reject(new Error('文件读取失败')); };
            reader.onload = function () { resolve(String(reader.result || '')); };
            reader.readAsDataURL(file);
        });
    }

    function loadImage(src) {
        return new Promise(function (resolve, reject) {
            var img = new Image();
            img.decoding = 'async';
            img.onload = function () { resolve(img); };
            img.onerror = function () { reject(new Error('图片无法解码')); };
            img.src = src;
        });
    }

    App.PainWall = {
        DESIGN_W: DESIGN_W,
        DESIGN_H: DESIGN_H,

        el: {},
        ctx: null,
        liveCtx: null,

        _opened: false,
        _ready: false,
        _loading: null,

        _wall: { version: 1, revision: 0, epoch: 0, actions: [], updatedAt: 0 },
        _customBrushes: [],
        _brushImages: new Map(),
        _stampCache: new Map(),
        _bboxCache: new Map(),
        _canvasRect: null,
        _renderScale: 1,
        _lastEraseRedraw: 0,

        _tool: 'brush',
        _brushId: 'pen',
        _color: COLORS[0],
        _sizeScale: 1,
        _noteMode: null,
        _noteColorIndex: 0,

        _draw: null,
        _erase: null,
        _activePointer: null,
        _liveRaf: 0,
        _eraseRaf: 0,
        _erasePoint: null,

        _undoStack: [],
        _adminVerified: false,
        _saveTimer: null,
        _dirty: false,
        _pendingRemote: null,
        _toastTimer: null,

        // ----------------------------------------------------------
        // 初始化
        // ----------------------------------------------------------

        init() {
            this.el.modal = document.getElementById('painWallModal');
            if (!this.el.modal) return;

            this.el.settingsModal = document.getElementById('settingsModal');
            this.el.entry = document.getElementById('painWallEntry');
            this.el.close = document.getElementById('closePainWall');
            this.el.stage = document.getElementById('painWallStage');
            this.el.surface = document.getElementById('painWallSurface');
            this.el.canvas = document.getElementById('painWallCanvas');
            this.el.live = document.getElementById('painWallLive');
            this.el.empty = document.getElementById('painWallEmpty');
            this.el.saveStatus = document.getElementById('painWallSaveStatus');

            this.el.toolbar = document.getElementById('painWallToolbar');
            this.el.colors = document.getElementById('painWallColors');
            this.el.size = document.getElementById('painWallSize');
            this.el.undo = document.getElementById('painWallUndo');
            this.el.brushBtn = document.getElementById('painWallBrushBtn');
            this.el.noteBar = document.getElementById('painWallNoteBar');
            this.el.noteDone = document.getElementById('painWallNoteDone');

            this.el.brushPanel = document.getElementById('painWallBrushPanel');
            this.el.brushGrid = document.getElementById('painWallBrushGrid');
            this.el.brushClose = document.getElementById('painWallBrushClose');
            this.el.brushImport = document.getElementById('painWallBrushImport');
            this.el.brushFile = document.getElementById('painWallBrushFile');
            this.el.sampleBrush = document.getElementById('painWallSampleBrush');

            this.el.adminBtn = document.getElementById('painWallAdminBtn');
            this.el.adminPanel = document.getElementById('painWallAdminPanel');
            this.el.adminClose = document.getElementById('painWallAdminClose');
            this.el.adminGate = document.getElementById('painWallAdminGate');
            this.el.adminPwd = document.getElementById('painWallAdminPwd');
            this.el.adminUnlock = document.getElementById('painWallAdminUnlock');
            this.el.adminNote = document.getElementById('painWallAdminNote');
            this.el.adminActions = document.getElementById('painWallAdminActions');
            this.el.exportBtn = document.getElementById('painWallExport');
            this.el.clearBtn = document.getElementById('painWallClear');

            this.ctx = this.el.canvas.getContext('2d', { alpha: true, desynchronized: true });
            this.liveCtx = this.el.live.getContext('2d', { alpha: true, desynchronized: true });

            if (!this.ctx || !this.liveCtx) {
                console.warn('[PainWall] 浏览器不支持画布');
                return;
            }

            this.restorePrefs();
            this.buildColors();
            this.setTool('brush');
            this.updateToolButtons();
            this.updateBrushLabel();
            this.bind();
            this.updateSaveStatus();

            App.Store?.watch?.('painWall', (data) => this.onRemoteWall(data));

            if (typeof ResizeObserver === 'function') {
                this._resizeObserver = new ResizeObserver(() => {
                    if (!this._opened) return;
                    if (this.layoutSurface()) this.redraw();
                });
                this._resizeObserver.observe(this.el.stage);
            }
        },

        bind() {
            var self = this;

            this.el.entry?.addEventListener('click', function () {
                self.el.settingsModal?.classList.remove('active');
                App.ModalSettings?.onClose?.();
                setTimeout(function () { self.open(); }, 140);
            });

            this.el.close?.addEventListener('click', function () { self.close(); });

            document.querySelectorAll('.pain-wall-tool[data-tool]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    self.setTool(btn.dataset.tool);
                });
            });

            this.el.brushBtn?.addEventListener('click', function () {
                self.togglePanel(self.el.brushPanel);
            });

            this.el.brushClose?.addEventListener('click', function () {
                self.el.brushPanel.hidden = true;
            });

            this.el.brushImport?.addEventListener('click', function () {
                self.el.brushFile?.click();
            });

            this.el.brushFile?.addEventListener('change', async function (e) {
                var files = Array.from(e.target.files || []);
                e.target.value = '';
                if (files.length) await self.importBrushFiles(files);
            });

            this.el.sampleBrush?.addEventListener('click', function () {
                self.downloadSampleBrush();
            });

            this.el.size?.addEventListener('input', function (e) {
                self._sizeScale = clamp(Number(e.target.value) || 1, 0.5, 2.5);
                self.savePrefs();
                self.scheduleLive();
            });

            this.el.undo?.addEventListener('click', function () { self.undo(); });
            this.el.noteDone?.addEventListener('click', function () { self.finishNoteMode(); });

            this.el.adminBtn?.addEventListener('click', function () { self.toggleAdminPanel(); });
            this.el.adminClose?.addEventListener('click', function () { self.closeAdminPanel(); });
            this.el.adminUnlock?.addEventListener('click', function () { self.unlockAdmin(); });
            this.el.adminPwd?.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    self.unlockAdmin();
                }
            });
            this.el.exportBtn?.addEventListener('click', function () { self.exportPng(); });
            this.el.clearBtn?.addEventListener('click', function () { self.clearWall(); });

            var press = function (e) { self.onPointerDown(e); };
            var move = function (e) { self.onPointerMove(e); };
            var release = function (e) { self.onPointerUp(e); };

            this.el.live.addEventListener('pointerdown', press);
            this.el.live.addEventListener('pointermove', move);
            this.el.live.addEventListener('pointerup', release);
            this.el.live.addEventListener('pointercancel', release);
            this.el.live.addEventListener('pointerleave', function (e) {
                if (e.pointerType === 'mouse' && !self._draw && !self._erase) {
                    self._erasePoint = null;
                    self.scheduleLive();
                }
            });

            document.addEventListener('keydown', function (e) {
                if (!self._opened) return;

                if (e.key === 'Escape') {
                    if (self._noteMode) {
                        self.finishNoteMode();
                    } else if (!self.el.brushPanel.hidden || !self.el.adminPanel.hidden) {
                        self.el.brushPanel.hidden = true;
                        self.closeAdminPanel();
                    } else {
                        self.close();
                    }
                    return;
                }

                if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'z') {
                    e.preventDefault();
                    self.undo();
                }
            });

            window.addEventListener('resize', function () {
                if (self._opened) self.layoutSurface();
            });
        },

        // ----------------------------------------------------------
        // 打开 / 关闭
        // ----------------------------------------------------------

        async open() {
            if (!this.el.modal) return;

            this._opened = true;
            this.el.modal.classList.add('active');

            if (!this._ready) await this.ensureReady();

            if (this.el.brushPanel && !this.el.brushPanel.hidden) this.renderBrushPanel();
            this.layoutSurface();
            this._canvasRect = this.el.live.getBoundingClientRect();
            this.redraw();
            this.updateSaveStatus();
            this.updateNoteBar();

            var self = this;
            setTimeout(function () {
                if (!self._opened) return;
                if (self.layoutSurface()) self.redraw();
            }, 360);
        },

        close() {
            if (!this._opened) return;

            this.finishNoteMode();
            this.el.brushPanel.hidden = true;
            this.closeAdminPanel();
            this.cancelDraw();
            this.cancelErase();
            this.clearLive();

            if (this._dirty) this.saveNow();
            else if (this._saveTimer) {
                clearTimeout(this._saveTimer);
                this._saveTimer = null;
            }

            this._opened = false;
            this.el.modal.classList.remove('active');
        },

        async ensureReady() {
            if (this._ready) return;
            if (this._loading) return this._loading;

            var self = this;
            this._loading = (async function () {
                await self.loadCustomBrushes();
                self.loadWall();
                self._ready = true;
            })().finally(function () {
                self._loading = null;
            });

            return this._loading;
        },

        layoutSurface() {
            if (!this.el.stage || !this.el.surface) return false;

            var width = Math.max(0, this.el.stage.clientWidth - 24);
            var height = Math.max(0, this.el.stage.clientHeight - 24);
            if (!width || !height) return false;

            var ratio = DESIGN_W / DESIGN_H;
            var w;
            var h;

            if (width / height > ratio) {
                h = height;
                w = h * ratio;
            } else {
                w = width;
                h = w / ratio;
            }

            this.el.surface.style.width = Math.max(1, Math.floor(w)) + 'px';
            this.el.surface.style.height = Math.max(1, Math.floor(h)) + 'px';

            // 画布按实际显示尺寸出图，而不是永远按 1920×1080 画：
            // 小屏 / 低分辨率班牌能少画一大半像素。
            var rect = this.el.live.getBoundingClientRect();
            var displayWidth = rect.width || w;
            var dpr = Math.min(1.25, window.devicePixelRatio || 1);
            var pixelWidth = Math.max(480, Math.min(DESIGN_W, Math.round(displayWidth * dpr)));
            var pixelHeight = Math.round(pixelWidth * DESIGN_H / DESIGN_W);
            var resized = this.el.canvas.width !== pixelWidth || this.el.canvas.height !== pixelHeight;

            if (resized) {
                this.el.canvas.width = pixelWidth;
                this.el.canvas.height = pixelHeight;
                this.el.live.width = pixelWidth;
                this.el.live.height = pixelHeight;
            }

            var scale = pixelWidth / DESIGN_W;
            this._renderScale = scale;
            this.ctx.setTransform(scale, 0, 0, scale, 0, 0);
            this.liveCtx.setTransform(scale, 0, 0, scale, 0, 0);
            this._canvasRect = this.el.live.getBoundingClientRect();

            return resized;
        },

        clearCanvas(ctx, canvas) {
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.restore();
        },

        togglePanel(panel) {
            var willOpen = panel.hidden;
            this.el.brushPanel.hidden = true;
            this.el.adminPanel.hidden = true;
            panel.hidden = !willOpen;
            if (willOpen && panel === this.el.brushPanel) this.renderBrushPanel();
        },

        // ----------------------------------------------------------
        // 数据
        // ----------------------------------------------------------

        emptyWall() {
            return { version: 1, revision: 0, epoch: 0, actions: [], updatedAt: 0 };
        },

        normalizeWall(raw) {
            var data = (raw && typeof raw === 'object') ? raw : {};
            var actions = Array.isArray(data.actions)
                ? data.actions.map((a) => this.normalizeAction(a)).filter(Boolean)
                : [];

            var actionCap = MAX_ACTIONS + 200;
            if (actions.length > actionCap) actions = actions.slice(actions.length - actionCap);

            return {
                version: 1,
                revision: Number(data.revision) || 0,
                epoch: Number(data.epoch) || 0,
                actions: actions,
                updatedAt: Number(data.updatedAt) || 0
            };
        },

        normalizeAction(raw) {
            if (!raw || typeof raw !== 'object' || !raw.id) return null;

            if (raw.kind === 'note') {
                if (!Number.isFinite(Number(raw.x)) || !Number.isFinite(Number(raw.y))) return null;
                return {
                    id: String(raw.id),
                    kind: 'note',
                    x: clamp(Number(raw.x), -100, DESIGN_W + 100),
                    y: clamp(Number(raw.y), -100, DESIGN_H + 100),
                    w: clamp(Number(raw.w) || 230, 100, 360),
                    h: clamp(Number(raw.h) || 175, 80, 300),
                    rot: clamp(Number(raw.rot) || 0, -8, 8),
                    paper: NOTE_PAPERS.some((p) => p.id === raw.paper) ? raw.paper : 'cream',
                    ts: Number(raw.ts) || Date.now()
                };
            }

            if (raw.kind === 'erase') {
                if (!raw.target) return null;
                return {
                    id: String(raw.id),
                    kind: 'erase',
                    target: String(raw.target),
                    ts: Number(raw.ts) || Date.now()
                };
            }

            if (raw.kind === 'stroke') {
                var points = Array.isArray(raw.points) ? raw.points.map(Number).filter(Number.isFinite) : [];
                if (points.length > MAX_POINTS * 2) points = points.slice(0, MAX_POINTS * 2);
                if (points.length % 2) points.pop();
                if (points.length < 2) return null;
                points = points.map(function (v) { return Math.round(v); });

                return {
                    id: String(raw.id),
                    kind: 'stroke',
                    brushId: String(raw.brushId || 'pen'),
                    color: isHexColor(raw.color) ? raw.color : COLORS[0],
                    size: clamp(Number(raw.size) || 6, 1, 160),
                    opacity: clamp(Number(raw.opacity) || 1, 0.03, 1),
                    points: points,
                    seed: Number(raw.seed) || 1,
                    noteId: raw.noteId ? String(raw.noteId) : '',
                    ts: Number(raw.ts) || Date.now()
                };
            }

            return null;
        },

        loadWall() {
            var data = App.Store ? App.Store.get('painWall') : null;
            this._wall = this.normalizeWall(data);
            this._undoStack = [];
            this._dirty = false;
            this._bboxCache.clear();
            this._stampCache.clear();
        },

        addAction(action) {
            var visibleCount = this.visibleActionCount();

            if (action.kind !== 'erase' && visibleCount >= MAX_ACTIONS) {
                this.toast('墙面满了，请管理员清理一下');
                return false;
            }

            if (this._wall.actions.length >= MAX_ACTIONS + 200) {
                this.toast('墙面记录太多了，请管理员清理一下');
                return false;
            }

            this._wall.actions.push(action);
            this._dirty = true;
            this.scheduleSave();
            return true;
        },

        bumpUndo(ids) {
            if (!ids || !ids.length) return;
            this._undoStack.push(ids);
            if (this._undoStack.length > UNDO_LIMIT) this._undoStack.shift();
        },

        scheduleSave() {
            var self = this;
            clearTimeout(this._saveTimer);
            this.setSaveStatus('保存中…', 'saving');

            this._saveTimer = setTimeout(function () {
                self._saveTimer = null;
                self.saveNow();
            }, 900);
        },

        saveNow(force) {
            if (!App.Store) return;

            var remote = force
                ? this.emptyWall()
                : this.normalizeWall(App.Store.get('painWall'));

            // 另一个窗口刚清空过：以清空操作为准
            if (!force && remote.epoch > this._wall.epoch) {
                this._wall = remote;
                this._undoStack = [];
                this._dirty = false;
                this.redraw();
                this.updateSaveStatus();
                return;
            }

            if (!force) {
                var map = new Map();
                remote.actions.forEach(function (a) { map.set(a.id, a); });
                this._wall.actions.forEach(function (a) { map.set(a.id, a); });

                var merged = Array.from(map.values()).sort(function (a, b) {
                    return (a.ts - b.ts) || String(a.id).localeCompare(String(b.id));
                });

                if (merged.length > MAX_ACTIONS + 200) {
                    merged = merged.slice(merged.length - (MAX_ACTIONS + 200));
                }

                this._wall.actions = merged;
                this._wall.revision = Math.max(remote.revision, this._wall.revision) + 1;
                this._wall.epoch = Math.max(remote.epoch, this._wall.epoch);
            } else {
                this._wall.revision += 1;
            }

            this._wall.updatedAt = Date.now();
            this._dirty = false;

            App.Store.set('painWall', {
                version: 1,
                revision: this._wall.revision,
                epoch: this._wall.epoch,
                actions: this._wall.actions.slice(),
                updatedAt: this._wall.updatedAt
            });

            this.updateSaveStatus();

            if (this._pendingRemote) {
                var pending = this._pendingRemote;
                this._pendingRemote = null;
                this.applyRemote(pending);
            }
        },

        onRemoteWall(data) {
            if (!this._ready) return;
            if (this._draw || this._erase) {
                this._pendingRemote = data;
                return;
            }
            this.applyRemote(data);
        },

        applyRemote(data) {
            var remote = this.normalizeWall(data);

            if (remote.epoch > this._wall.epoch) {
                this._wall = remote;
                this._undoStack = [];
                this._dirty = false;
                if (this._noteMode && this.collectErased().has(this._noteMode)) {
                    this._noteMode = null;
                    this.updateNoteBar();
                }
                this.redraw();
                this.toast('墙面已被管理员清空');
                return;
            }

            var localMap = new Map();
            this._wall.actions.forEach(function (a) { localMap.set(a.id, a); });

            var changed = false;
            remote.actions.forEach(function (a) {
                if (!localMap.has(a.id)) {
                    localMap.set(a.id, a);
                    changed = true;
                }
            });

            if (!changed) {
                this._wall.revision = Math.max(this._wall.revision, remote.revision);
                return;
            }

            this._wall.actions = Array.from(localMap.values()).sort(function (a, b) {
                return (a.ts - b.ts) || String(a.id).localeCompare(String(b.id));
            });
            this._wall.revision = Math.max(this._wall.revision, remote.revision);
            this.redraw();
        },

        updateSaveStatus() {
            if (!this.el.saveStatus) return;

            if (!App.Store) {
                this.setSaveStatus('仅保存在本页', 'offline');
            } else if (!App.Store.available) {
                this.setSaveStatus('本地服务未连接，恢复后自动保存', 'offline');
            } else {
                this.setSaveStatus('已保存', '');
            }
        },

        setSaveStatus(text, kind) {
            if (!this.el.saveStatus) return;
            this.el.saveStatus.textContent = text;
            this.el.saveStatus.className = 'pain-wall-save' + (kind ? ' ' + kind : '');
        },

        // ----------------------------------------------------------
        // 渲染
        // ----------------------------------------------------------

        collectErased() {
            var erased = new Set();
            this._wall.actions.forEach(function (a) {
                if (a.kind === 'erase') erased.add(a.target);
            });
            return erased;
        },

        noteMap() {
            var map = new Map();
            this._wall.actions.forEach(function (a) {
                if (a.kind === 'note') map.set(a.id, a);
            });
            return map;
        },

        visibleActionCount() {
            var erased = this.collectErased();
            var notes = this.noteMap();
            var count = 0;

            this._wall.actions.forEach(function (a) {
                if (a.kind === 'erase' || erased.has(a.id)) return;
                if (a.kind === 'note') { count += 1; return; }
                if (a.kind !== 'stroke') return;
                if (!a.noteId) { count += 1; return; }
                var note = notes.get(a.noteId);
                if (note && !erased.has(note.id)) count += 1;
            });

            return count;
        },

        hasVisibleContent() {
            return this.visibleActionCount() > 0;
        },

        redraw() {
            if (!this.ctx) return;
            var ctx = this.ctx;
            this.clearCanvas(ctx, this.el.canvas);
            this.renderActions(ctx);

            if (this.el.empty) this.el.empty.hidden = this.hasVisibleContent();
        },

        renderActions(ctx) {
            var erased = this.collectErased();
            var notes = this.noteMap();

            this._wall.actions.forEach((a) => {
                if (a.kind === 'erase') return;
                if (erased.has(a.id)) return;

                if (a.kind === 'note') {
                    this.drawNote(ctx, a, NOTES_PAPER(a.paper));
                    return;
                }

                if (a.kind !== 'stroke') return;

                var note = null;
                if (a.noteId) {
                    note = notes.get(a.noteId);
                    if (!note || erased.has(note.id)) return;
                }

                this.drawStrokeAction(ctx, a, note);
            });
        },

        drawStrokeAction(ctx, action, note) {
            var brush = this.getBrush(action.brushId) || BUILTIN_BRUSHES[0];

            if (!note) {
                this.renderStroke(ctx, action.points, action, brush);
                return;
            }

            ctx.save();
            ctx.translate(note.x, note.y);
            ctx.rotate(note.rot * Math.PI / 180);
            ctx.beginPath();
            ctx.rect(-note.w / 2, -note.h / 2, note.w, note.h);
            ctx.clip();
            this.renderStroke(ctx, action.points, action, brush);
            ctx.restore();
        },

        drawNote(ctx, note, paper) {
            var w = note.w;
            var h = note.h;

            ctx.save();
            ctx.translate(note.x, note.y);
            ctx.rotate(note.rot * Math.PI / 180);

            ctx.save();
            ctx.shadowColor = 'rgba(0,0,0,.30)';
            ctx.shadowBlur = 14;
            ctx.shadowOffsetY = 7;
            ctx.fillStyle = paper ? paper.bg : '#f7edc4';
            this.roundRect(ctx, -w / 2, -h / 2, w, h, 7);
            ctx.fill();
            ctx.restore();

            ctx.globalAlpha = .18;
            ctx.strokeStyle = paper ? paper.edge : '#e3d49b';
            ctx.lineWidth = 2;
            this.roundRect(ctx, -w / 2 + 1, -h / 2 + 1, w - 2, h - 2, 6);
            ctx.stroke();

            ctx.globalAlpha = .45;
            ctx.fillStyle = paper ? paper.tape : 'rgba(255,255,255,.55)';
            ctx.fillRect(-36, -h / 2 - 6, 72, 15);

            ctx.globalAlpha = .06;
            ctx.fillStyle = '#000';
            ctx.fillRect(-w / 2, h / 2 - 16, w, 16);

            ctx.restore();
        },

        roundRect(ctx, x, y, w, h, r) {
            var radius = Math.min(r, w / 2, h / 2);
            ctx.beginPath();
            ctx.moveTo(x + radius, y);
            ctx.lineTo(x + w - radius, y);
            ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
            ctx.lineTo(x + w, y + h - radius);
            ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
            ctx.lineTo(x + radius, y + h);
            ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
            ctx.lineTo(x, y + radius);
            ctx.quadraticCurveTo(x, y, x + radius, y);
            ctx.closePath();
        },

        // ----------------------------------------------------------
        // 笔刷渲染
        // ----------------------------------------------------------

        renderStroke(ctx, flatPoints, action, brush) {
            if (!flatPoints || flatPoints.length < 2) return;

            var engine = brush.engine || 'pen';
            var size = clamp(Number(action.size) || brush.size || 6, 1, 160);
            var color = action.color || '#1f2328';
            var opacity = clamp(Number(action.opacity) || brush.opacity || 1, 0.02, 1);
            var seed = Number(action.seed) || 1;

            ctx.save();
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.strokeStyle = color;
            ctx.fillStyle = color;
            ctx.globalAlpha = opacity;

            if (engine === 'pen') {
                this.smoothPath(ctx, flatPoints);
                ctx.lineWidth = size;
                ctx.stroke();
            } else if (engine === 'marker' || engine === 'highlighter') {
                this.smoothPath(ctx, flatPoints);
                ctx.lineWidth = size;
                ctx.globalAlpha = Math.min(opacity, engine === 'highlighter' ? .26 : .62);
                ctx.stroke();
            } else if (engine === 'ink') {
                this.drawInk(ctx, flatPoints, size);
            } else if (engine === 'chalk') {
                this.drawChalk(ctx, flatPoints, size, seed, color, opacity);
            } else if (engine === 'crayon') {
                this.drawCrayon(ctx, flatPoints, size, seed, color, opacity);
            } else if (engine === 'spray') {
                this.drawSpray(ctx, flatPoints, size, seed, color, opacity);
            } else if (engine === 'stamp') {
                this.drawStamp(ctx, flatPoints, size, seed, action, brush);
            } else {
                this.smoothPath(ctx, flatPoints);
                ctx.lineWidth = size;
                ctx.stroke();
            }

            ctx.restore();
        },

        smoothPath(ctx, flatPoints) {
            var n = flatPoints.length / 2;
            ctx.beginPath();
            ctx.moveTo(flatPoints[0], flatPoints[1]);

            if (n === 1) return;

            if (n === 2) {
                ctx.lineTo(flatPoints[2], flatPoints[3]);
                return;
            }

            for (var i = 1; i < n - 1; i++) {
                var x = flatPoints[i * 2];
                var y = flatPoints[i * 2 + 1];
                var nx = flatPoints[i * 2 + 2];
                var ny = flatPoints[i * 2 + 3];
                ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
            }

            ctx.lineTo(flatPoints[(n - 1) * 2], flatPoints[(n - 1) * 2 + 1]);
        },

        drawInk(ctx, flatPoints, size) {
            var n = flatPoints.length / 2;
            if (n < 2) return;

            for (var i = 1; i < n; i++) {
                var t = i / (n - 1);
                var width = size * (.30 + .70 * Math.sin(Math.PI * t));
                ctx.beginPath();
                ctx.lineWidth = Math.max(1, width);
                ctx.moveTo(flatPoints[(i - 1) * 2], flatPoints[(i - 1) * 2 + 1]);
                ctx.lineTo(flatPoints[i * 2], flatPoints[i * 2 + 1]);
                ctx.stroke();
            }
        },

        drawChalk(ctx, flatPoints, size, seed, color, opacity) {
            var rng = makeRng(seed);
            var samples = this.resample(flatPoints, Math.max(1.5, size * .26), 1800);
            var dots = 0;

            for (var i = 0; i < samples.length && dots < 2600; i++) {
                var s = samples[i];
                for (var k = 0; k < 1 && dots < 1400; k++, dots++) {
                    var a = rng() * Math.PI * 2;
                    var r = rng() * size * .55;
                    ctx.globalAlpha = opacity * (.18 + rng() * .50);
                    ctx.beginPath();
                    ctx.arc(s.x + Math.cos(a) * r, s.y + Math.sin(a) * r,
                        Math.max(.6, size * .10 * (.55 + rng())), 0, Math.PI * 2);
                    ctx.fillStyle = color;
                    ctx.fill();
                }
            }
        },

        drawCrayon(ctx, flatPoints, size, seed, color, opacity) {
            var rng = makeRng(seed);
            for (var pass = 0; pass < 2; pass++) {
                var offset = (pass - 1) * size * .17;
                var jittered = [];

                for (var i = 0; i < flatPoints.length; i += 2) {
                    jittered.push(
                        flatPoints[i] + (rng() - .5) * size * .20 + offset,
                        flatPoints[i + 1] + (rng() - .5) * size * .20 + offset
                    );
                }

                this.smoothPath(ctx, jittered);
                ctx.lineWidth = Math.max(1, size * .52);
                ctx.globalAlpha = opacity * .34;
                ctx.strokeStyle = color;
                ctx.stroke();
            }
        },

        drawSpray(ctx, flatPoints, size, seed, color, opacity) {
            var rng = makeRng(seed);
            var samples = this.resample(flatPoints, Math.max(2, size * .34), 1600);
            var dots = 0;

            for (var i = 0; i < samples.length && dots < 2600; i++) {
                var s = samples[i];
                var count = 3 + Math.floor(rng() * 4);
                for (var k = 0; k < count && dots < 1400; k++, dots++) {
                    var a = rng() * Math.PI * 2;
                    var r = Math.sqrt(rng()) * size * .62;
                    ctx.globalAlpha = opacity * (.14 + rng() * .34);
                    ctx.beginPath();
                    ctx.arc(s.x + Math.cos(a) * r, s.y + Math.sin(a) * r,
                        Math.max(.7, rng() * size * .08), 0, Math.PI * 2);
                    ctx.fillStyle = color;
                    ctx.fill();
                }
            }
        },

        drawStamp(ctx, flatPoints, size, seed, action, brush) {
            var img = this._brushImages.get(brush.id);
            if (!img) return;

            var rng = makeRng(seed);
            var spacing = Math.max(2, size * (Number(brush.spacing) || .32));
            var samples = this.resample(flatPoints, spacing, 900);
            var source = this.getStampSource(brush, img, action.color, size);

            for (var i = 0; i < samples.length && i < 900; i++) {
                var s = samples[i];
                var rot = 0;
                if (brush.rotation === 'follow') rot = s.angle;
                else if (brush.rotation === 'random') rot = rng() * Math.PI * 2;

                ctx.save();
                ctx.translate(
                    s.x + (rng() - .5) * size * (Number(brush.jitter) || 0),
                    s.y + (rng() - .5) * size * (Number(brush.jitter) || 0)
                );
                ctx.rotate(rot);
                ctx.globalAlpha = Math.min(1, action.opacity || brush.opacity || .9);
                var sw = source.width;
                var sh = source.height;
                ctx.drawImage(source, -sw / 2, -sh / 2, sw, sh);
                ctx.restore();
            }
        },

        getStampSource(brush, img, color, size) {
            var px = Math.max(6, Math.round(size));
            var key = brush.id + '|' + color + '|' + px + '|' + (brush.tint ? 't' : 'o');
            var cached = this._stampCache.get(key);
            if (cached) return cached;

            var canvas = document.createElement('canvas');
            canvas.width = px;
            canvas.height = px;
            var ctx = canvas.getContext('2d');
            if (!ctx) return img;

            var scale = Math.min(px / img.naturalWidth, px / img.naturalHeight);
            var w = Math.max(1, img.naturalWidth * scale);
            var h = Math.max(1, img.naturalHeight * scale);

            ctx.drawImage(img, (px - w) / 2, (px - h) / 2, w, h);

            if (brush.tint !== false) {
                ctx.globalCompositeOperation = 'source-in';
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, px, px);
            }

            this._stampCache.set(key, canvas);
            if (this._stampCache.size > 36) {
                this._stampCache.delete(this._stampCache.keys().next().value);
            }
            return canvas;
        },

        resample(flatPoints, step, limit) {
            var n = flatPoints.length / 2;
            var out = [];
            var max = limit || 1800;
            if (n < 1) return out;

            var prevX = flatPoints[0];
            var prevY = flatPoints[1];
            out.push({ x: prevX, y: prevY, angle: 0 });

            var carry = 0;

            for (var i = 1; i < n && out.length < max; i++) {
                var x = flatPoints[i * 2];
                var y = flatPoints[i * 2 + 1];
                var dx = x - prevX;
                var dy = y - prevY;
                var len = Math.hypot(dx, dy);

                if (!len) continue;

                var angle = Math.atan2(dy, dx);
                var pos = 0;

                while (out.length < max && carry + (len - pos) >= step) {
                    pos += step - carry;
                    carry = 0;
                    var t = pos / len;
                    out.push({
                        x: prevX + dx * t,
                        y: prevY + dy * t,
                        angle: angle
                    });
                }

                carry += len - pos;
                prevX = x;
                prevY = y;
            }

            return out;
        },

        // ----------------------------------------------------------
        // 指针 / 绘制
        // ----------------------------------------------------------

        canvasPoint(e) {
            var rect = this._canvasRect;
            if (!rect || !rect.width || !rect.height) {
                rect = this.el.live.getBoundingClientRect();
                this._canvasRect = rect;
            }
            if (!rect.width || !rect.height) return null;
            return {
                x: (e.clientX - rect.left) / rect.width * DESIGN_W,
                y: (e.clientY - rect.top) / rect.height * DESIGN_H
            };
        },

        onPointerDown(e) {
            if (!this._opened) return;
            if (this._activePointer !== null) return;
            if (e.pointerType === 'mouse' && e.button !== 0) return;

            this._canvasRect = this.el.live.getBoundingClientRect();
            var p = this.canvasPoint(e);
            if (!p) return;

            e.preventDefault();
            this._activePointer = e.pointerId;
            try { this.el.live.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }

            if (this._tool === 'note') {
                this.placeOrEnterNote(p);
                this._activePointer = null;
                return;
            }

            if (this._tool === 'eraser') {
                this.startErase(p);
                return;
            }

            this.startDraw(p);
        },

        onPointerMove(e) {
            if (this._activePointer !== e.pointerId) {
                if (e.pointerType === 'mouse' && this._tool === 'eraser' && !this._draw) {
                    var mp = this.canvasPoint(e);
                    if (mp) {
                        this._erasePoint = mp;
                        this.scheduleLive();
                    }
                }
                return;
            }

            var events = [];
            if (typeof e.getCoalescedEvents === 'function') {
                events = e.getCoalescedEvents();
            }
            if (!events.length) events = [e];

            if (this._erase) {
                var last = events[events.length - 1];
                var ep = this.canvasPoint(last);
                if (ep) {
                    this._erasePoint = ep;
                    this.scheduleErase();
                }
                return;
            }

            if (!this._draw) return;

            for (var i = 0; i < events.length; i++) {
                var p = this.canvasPoint(events[i]);
                if (p) this.addDrawPoint(p);
            }

            this.scheduleLive();
        },

        onPointerUp(e) {
            if (this._activePointer !== e.pointerId) return;
            try { this.el.live.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
            this._activePointer = null;

            if (this._erase) this.finishErase();
            else if (this._draw) this.finishDraw();
        },

        startDraw(p) {
            var note = this._noteMode ? this.noteById(this._noteMode) : null;
            var local = note ? this.worldToNote(note, p.x, p.y) : { x: p.x, y: p.y };

            if (note && !this.pointInNote(note, local)) {
                this.toast('请画在便签纸里面');
                this._activePointer = null;
                return;
            }

            var brush = this.getBrush(this._brushId) || BUILTIN_BRUSHES[0];

            this._draw = {
                brushId: brush.id,
                noteId: note ? note.id : '',
                color: this._color,
                size: clamp(brush.size * this._sizeScale, 1, 160),
                opacity: clamp(brush.opacity || 1, .05, 1),
                seed: Math.floor(Math.random() * 2147483647),
                points: [Math.round(local.x), Math.round(local.y)],
                lastX: local.x,
                lastY: local.y
            };

            this.scheduleLive();
        },

        addDrawPoint(p) {
            if (!this._draw) return;

            var note = this._draw.noteId ? this.noteById(this._draw.noteId) : null;
            var local = note ? this.worldToNote(note, p.x, p.y) : { x: p.x, y: p.y };

            if (note && !this.pointInNote(note, local, 2)) return;

            var dist = Math.hypot(local.x - this._draw.lastX, local.y - this._draw.lastY);
            if (dist < 2) return;
            if (this._draw.points.length >= MAX_POINTS * 2) return;

            var px = Math.round(local.x);
            var py = Math.round(local.y);
            var lastPx = this._draw.points[this._draw.points.length - 2];
            var lastPy = this._draw.points[this._draw.points.length - 1];
            if (px === lastPx && py === lastPy) return;

            this._draw.points.push(px, py);
            this._draw.lastX = local.x;
            this._draw.lastY = local.y;
        },

        finishDraw() {
            var draw = this._draw;
            this._draw = null;

            if (!draw) {
                this.clearLive();
                return;
            }

            if (draw.points.length < 2) {
                this.clearLive();
                return;
            }

            var action = {
                id: randId(),
                kind: 'stroke',
                brushId: draw.brushId,
                color: draw.color,
                size: draw.size,
                opacity: draw.opacity,
                points: draw.points.slice(),
                seed: draw.seed,
                noteId: draw.noteId || '',
                ts: Date.now()
            };

            if (!this.addAction(action)) {
                this.clearLive();
                return;
            }

            this.bumpUndo([action.id]);
            this.drawStrokeAction(this.ctx, action, draw.noteId ? this.noteById(draw.noteId) : null);
            this.clearLive();

            if (this.el.empty) this.el.empty.hidden = true;

            if (this._pendingRemote) {
                var pending = this._pendingRemote;
                this._pendingRemote = null;
                this.applyRemote(pending);
            }
        },

        cancelDraw() {
            this._draw = null;
            this.clearLive();
        },

        scheduleLive() {
            if (!this._opened) return;
            if (this._liveRaf) return;
            var self = this;
            this._liveRaf = requestAnimationFrame(function () {
                self._liveRaf = 0;
                self.renderLive();
            });
        },

        renderLive() {
            if (!this.liveCtx) return;
            var ctx = this.liveCtx;
            this.clearCanvas(ctx, this.el.live);

            if (this._draw) {
                var fake = {
                    brushId: this._draw.brushId,
                    color: this._draw.color,
                    size: this._draw.size,
                    opacity: this._draw.opacity,
                    seed: this._draw.seed,
                    points: this._draw.points
                };
                var note = this._draw.noteId ? this.noteById(this._draw.noteId) : null;
                this.drawStrokeAction(ctx, fake, note);
                return;
            }

            if (this._erasePoint) {
                var p = this._erasePoint;
                var radius = this.eraserRadius();
                ctx.save();
                ctx.beginPath();
                ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(255,255,255,.20)';
                ctx.fill();
                ctx.lineWidth = 1.5;
                ctx.strokeStyle = 'rgba(60,40,25,.55)';
                ctx.stroke();
                ctx.restore();
            }
        },

        clearLive() {
            if (this._liveRaf) {
                cancelAnimationFrame(this._liveRaf);
                this._liveRaf = 0;
            }
            if (this.liveCtx) this.clearCanvas(this.liveCtx, this.el.live);
        },

        eraserRadius() {
            return Math.max(4, 10 * this._sizeScale);
        },

        // ----------------------------------------------------------
        // 橡皮
        // ----------------------------------------------------------

        startErase(p) {
            this._erase = { ids: [], targets: new Set() };
            this._erasePoint = p;
            this._lastEraseRedraw = 0;
            this.scheduleErase();
        },

        scheduleErase() {
            if (!this._opened || this._eraseRaf) return;
            var self = this;
            this._eraseRaf = requestAnimationFrame(function () {
                self._eraseRaf = 0;
                if (!self._erase || !self._erasePoint) return;
                self.eraseAt(self._erasePoint);
                self.scheduleLive();
            });
        },

        finishErase() {
            var group = this._erase ? this._erase.ids.slice() : [];
            this._erase = null;
            this._erasePoint = null;
            this.clearLive();

            if (group.length) {
                this.bumpUndo(group);
                this.scheduleSave();
            }

            if (this._pendingRemote) {
                var pending = this._pendingRemote;
                this._pendingRemote = null;
                this.applyRemote(pending);
            }
        },

        cancelErase() {
            this._erase = null;
            this._erasePoint = null;
            this.clearLive();
        },

        eraseAt(p) {
            if (!this._erase) return false;
            var changed = false;

            var erased = this.collectErased();
            var notes = this.noteMap();
            var radius = this.eraserRadius();
            var self = this;
            var noteMode = this._noteMode ? this.noteById(this._noteMode) : null;
            var noteModeLocal = noteMode ? this.worldToNote(noteMode, p.x, p.y) : null;
            var hitNote = !noteMode ? this.noteAt(p.x, p.y) : null;

            this._wall.actions.forEach(function (a) {
                if (a.kind !== 'stroke') return;
                if (erased.has(a.id) || self._erase.targets.has(a.id)) return;

                var note = a.noteId ? notes.get(a.noteId) : null;

                if (noteMode) {
                    if (a.noteId !== noteMode.id) return;
                    if (!noteModeLocal || !self.pointInNote(noteMode, noteModeLocal, radius)) return;
                    if (self.strokeHit(a, noteModeLocal, radius, noteMode) && self.eraseTarget(a.id, erased)) changed = true;
                    return;
                }

                if (a.noteId) {
                    if (!note || erased.has(note.id)) return;
                    var local = self.worldToNote(note, p.x, p.y);
                    if (!self.pointInNote(note, local, radius)) return;
                    if (self.strokeHit(a, local, radius, note) && self.eraseTarget(a.id, erased)) changed = true;
                    return;
                }

                if (self.strokeHit(a, p, radius, null) && self.eraseTarget(a.id, erased)) changed = true;
            });

            // 先擦笔画；只有橡皮所在位置没有任何笔画时，才整张移除便签
            if (!changed && hitNote && !erased.has(hitNote.id) && !this._erase.targets.has(hitNote.id)) {
                if (this.eraseTarget(hitNote.id, erased)) changed = true;
            }

            return changed;
        },

        eraseTarget(id, erased) {
            if (!this._erase || this._erase.targets.has(id)) return false;

            var target = this._wall.actions.find(function (a) { return a.id === id; });
            if (!target) return false;

            this._erase.targets.add(id);

            var action = {
                id: randId('e_'),
                kind: 'erase',
                target: id,
                ts: Date.now()
            };

            if (this.addAction(action)) {
                this._erase.ids.push(action.id);
                if (erased) erased.add(id);

                var region = this.actionRegion(target);
                if (region) this.redrawRegion(region);
                return true;
            }
            return false;
        },

        noteBounds(note) {
            var rad = Math.abs(note.rot) * Math.PI / 180;
            var halfW = Math.abs(Math.cos(rad)) * note.w / 2 + Math.abs(Math.sin(rad)) * note.h / 2;
            var halfH = Math.abs(Math.sin(rad)) * note.w / 2 + Math.abs(Math.cos(rad)) * note.h / 2;
            return {
                x: note.x - halfW,
                y: note.y - halfH,
                w: halfW * 2,
                h: halfH * 2
            };
        },

        strokeBBox(action) {
            var box = this._bboxCache.get(action.id);
            if (box) return box;

            var pts = action.points || [];
            var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (var i = 0; i < pts.length; i += 2) {
                if (pts[i] < minX) minX = pts[i];
                if (pts[i] > maxX) maxX = pts[i];
                if (pts[i + 1] < minY) minY = pts[i + 1];
                if (pts[i + 1] > maxY) maxY = pts[i + 1];
            }
            if (!isFinite(minX)) return null;

            box = { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
            this._bboxCache.set(action.id, box);
            return box;
        },

        actionRegion(action) {
            if (!action) return null;

            if (action.kind === 'note') {
                var noteBox = this.noteBounds(action);
                return { x: noteBox.x - 34, y: noteBox.y - 34, w: noteBox.w + 68, h: noteBox.h + 68 };
            }

            if (action.kind !== 'stroke') return null;

            if (action.noteId) {
                var note = this.noteById(action.noteId);
                if (!note) return null;
                var nb = this.noteBounds(note);
                var pad = (action.size || 6) + 24;
                return { x: nb.x - pad, y: nb.y - pad, w: nb.w + pad * 2, h: nb.h + pad * 2 };
            }

            var box = this.strokeBBox(action);
            if (!box) return null;
            var margin = (action.size || 6) / 2 + 10;
            return {
                x: box.minX - margin,
                y: box.minY - margin,
                w: box.maxX - box.minX + margin * 2,
                h: box.maxY - box.minY + margin * 2
            };
        },

        intersects(a, b) {
            return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        },

        redrawRegion(region) {
            if (!this.ctx || !region) return;

            var x = clamp(region.x, 0, DESIGN_W);
            var y = clamp(region.y, 0, DESIGN_H);
            var w = clamp(region.x + region.w, 0, DESIGN_W) - x;
            var h = clamp(region.y + region.h, 0, DESIGN_H) - y;
            if (w <= 0 || h <= 0) return;

            var ctx = this.ctx;
            var scale = this._renderScale || 1;
            var sx = Math.floor(x * scale);
            var sy = Math.floor(y * scale);
            var sw = Math.ceil(w * scale) + 1;
            var sh = Math.ceil(h * scale) + 1;

            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(sx, sy, sw, sh);
            ctx.restore();

            var erased = this.collectErased();
            var notes = this.noteMap();
            var rect = { x: x, y: y, w: w, h: h };

            ctx.save();
            ctx.beginPath();
            ctx.rect(x, y, w, h);
            ctx.clip();
            this.renderActionsInRect(ctx, rect, erased, notes);
            ctx.restore();
        },

        renderActionsInRect(ctx, rect, erased, notes) {
            var self = this;

            this._wall.actions.forEach(function (a) {
                if (a.kind === 'erase' || erased.has(a.id)) return;

                if (a.kind === 'note') {
                    var nb = self.noteBounds(a);
                    if (!self.intersects(nb, rect)) return;
                    self.drawNote(ctx, a, NOTES_PAPER(a.paper));
                    return;
                }

                if (a.kind !== 'stroke') return;

                if (a.noteId) {
                    var note = notes.get(a.noteId);
                    if (!note || erased.has(note.id)) return;
                    var noteBox = self.noteBounds(note);
                    if (!self.intersects(noteBox, rect)) return;
                    self.drawStrokeAction(ctx, a, note);
                    return;
                }

                var box = self.strokeBBox(a);
                if (!box) return;
                var strokeBox = {
                    x: box.minX - (a.size || 6) / 2 - 2,
                    y: box.minY - (a.size || 6) / 2 - 2,
                    w: box.maxX - box.minX + (a.size || 6) + 4,
                    h: box.maxY - box.minY + (a.size || 6) + 4
                };
                if (!self.intersects(strokeBox, rect)) return;
                self.drawStrokeAction(ctx, a, null);
            });
        },

        strokeHit(action, point, radius, note) {
            var pts = action.points;
            if (!pts || pts.length < 2) return false;

            var threshold = Math.max(3, (Number(action.size) || 6) / 2 + radius * .55);
            var box = this._bboxCache.get(action.id);

            if (!box) {
                var minX = Infinity;
                var minY = Infinity;
                var maxX = -Infinity;
                var maxY = -Infinity;

                for (var b = 0; b < pts.length; b += 2) {
                    if (pts[b] < minX) minX = pts[b];
                    if (pts[b] > maxX) maxX = pts[b];
                    if (pts[b + 1] < minY) minY = pts[b + 1];
                    if (pts[b + 1] > maxY) maxY = pts[b + 1];
                }

                box = { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
                this._bboxCache.set(action.id, box);
            }

            var minX = box.minX;
            var minY = box.minY;
            var maxX = box.maxX;
            var maxY = box.maxY;

            if (point.x < minX - threshold || point.x > maxX + threshold ||
                point.y < minY - threshold || point.y > maxY + threshold) {
                return false;
            }

            for (var j = 2; j < pts.length; j += 2) {
                if (distToSegment(point.x, point.y, pts[j - 2], pts[j - 1], pts[j], pts[j + 1]) <= threshold) {
                    return true;
                }
            }

            return false;
        },

        // ----------------------------------------------------------
        // 便签（只支持手写）
        // ----------------------------------------------------------

        placeOrEnterNote(p) {
            var hit = this.noteAt(p.x, p.y);
            if (hit) {
                this.enterNoteMode(hit.id);
                return;
            }

            var noteCount = this._wall.actions.filter((a) => a.kind === 'note').length;
            if (noteCount >= MAX_NOTES) {
                this.toast('便签太多了，请管理员清理一下');
                return;
            }

            var w = 230;
            var h = 175;
            var paper = NOTE_PAPERS[this._noteColorIndex++ % NOTE_PAPERS.length];

            var note = {
                id: randId('n_'),
                kind: 'note',
                x: clamp(p.x, w / 2 + 16, DESIGN_W - w / 2 - 16),
                y: clamp(p.y, h / 2 + 16, DESIGN_H - h / 2 - 16),
                w: w,
                h: h,
                rot: (Math.random() * 4.4 - 2.2),
                paper: paper.id,
                ts: Date.now()
            };

            if (!this.addAction(note)) return;

            this.bumpUndo([note.id]);
            this.enterNoteMode(note.id);
            this.redraw();
        },

        enterNoteMode(noteId) {
            var note = this.noteById(noteId);
            if (!note) return;

            this._noteMode = note.id;
            this.setTool('brush', true);
            this.updateNoteBar();
            this.toast('在便签纸里手写，写完点「完成」');
        },

        finishNoteMode() {
            if (!this._noteMode) return;
            this._noteMode = null;
            this.updateNoteBar();
        },

        updateNoteBar() {
            if (!this.el.noteBar) return;
            this.el.noteBar.hidden = !this._noteMode;
        },

        noteById(id) {
            if (!id) return null;
            return this._wall.actions.find((a) => a.kind === 'note' && a.id === id) || null;
        },

        noteAt(x, y) {
            var erased = this.collectErased();
            for (var i = this._wall.actions.length - 1; i >= 0; i--) {
                var a = this._wall.actions[i];
                if (a.kind !== 'note' || erased.has(a.id)) continue;
                var local = this.worldToNote(a, x, y);
                if (this.pointInNote(a, local)) return a;
            }
            return null;
        },

        worldToNote(note, x, y) {
            var dx = x - note.x;
            var dy = y - note.y;
            var r = -note.rot * Math.PI / 180;
            return {
                x: dx * Math.cos(r) - dy * Math.sin(r),
                y: dx * Math.sin(r) + dy * Math.cos(r)
            };
        },

        pointInNote(note, point, pad) {
            var extra = pad || 0;
            return Math.abs(point.x) <= note.w / 2 + extra &&
                Math.abs(point.y) <= note.h / 2 + extra;
        },

        // ----------------------------------------------------------
        // 工具 / 颜色 / 笔刷
        // ----------------------------------------------------------

        setTool(tool, keepNoteMode) {
            if (tool !== 'brush' && tool !== 'eraser' && tool !== 'note') return;

            this._tool = tool;

            if (tool === 'note' && !keepNoteMode) {
                this.finishNoteMode();
            }

            this.updateToolButtons();
            if (this.el.stage) this.el.stage.dataset.tool = tool;

            if (tool !== 'brush' && tool !== 'eraser') {
                this._erasePoint = null;
            }

            this.scheduleLive();
        },

        updateToolButtons() {
            document.querySelectorAll('.pain-wall-tool[data-tool]').forEach((btn) => {
                btn.classList.toggle('active', btn.dataset.tool === this._tool);
            });
        },

        buildColors() {
            if (!this.el.colors) return;
            this.el.colors.innerHTML = '';

            COLORS.forEach((color) => {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'pain-wall-color' + (color === this._color ? ' active' : '');
                btn.style.setProperty('--swatch', color);
                btn.title = color;
                btn.addEventListener('click', () => this.setColor(color));
                this.el.colors.appendChild(btn);
            });
        },

        setColor(color) {
            if (!isHexColor(color)) return;
            this._color = color;
            this.el.colors?.querySelectorAll('.pain-wall-color').forEach((btn) => {
                btn.classList.toggle('active', btn.style.getPropertyValue('--swatch') === color);
            });
            this.savePrefs();
        },

        setBrush(id) {
            var brush = this.getBrush(id);
            if (!brush) return;

            this._brushId = brush.id;
            this.updateBrushLabel();
            if (this.el.brushPanel && !this.el.brushPanel.hidden) this.renderBrushPanel();
            this.savePrefs();
            this.scheduleLive();
        },

        getBrush(id) {
            return BUILTIN_BRUSHES.find((b) => b.id === id) ||
                this._customBrushes.find((b) => b.id === id) ||
                null;
        },

        updateBrushLabel() {
            if (!this.el.brushBtn) return;
            var brush = this.getBrush(this._brushId) || BUILTIN_BRUSHES[0];
            this.el.brushBtn.textContent = brush.name;
        },

        // ----------------------------------------------------------
        // 自定义笔刷文件
        // ----------------------------------------------------------

        async importBrushFiles(files) {
            var imported = [];

            for (var i = 0; i < files.length; i++) {
                var file = files[i];
                if (this._customBrushes.length >= MAX_CUSTOM_BRUSHES) {
                    this.toast('自定义笔刷最多 ' + MAX_CUSTOM_BRUSHES + ' 个');
                    break;
                }

                try {
                    var brush = await this.parseBrushFile(file);
                    if (brush) {
                        this._customBrushes.push(brush);
                        imported.push(brush);
                    }
                } catch (err) {
                    console.warn('[PainWall] 笔刷导入失败:', file.name, err);
                    this.toast('「' + file.name + '」导入失败');
                }
            }

            if (!imported.length) return;

            await this.saveCustomBrushes();
            this.setBrush(imported[0].id);
            this.renderBrushPanel();
            this.toast('已导入 ' + imported.length + ' 个笔刷');
        },

        async parseBrushFile(file) {
            if (!file || !file.size || file.size > MAX_IMPORT_BYTES) {
                throw new Error('文件过大');
            }

            var name = String(file.name || '').replace(/\.[^.]+$/, '').slice(0, 24) || '自定义笔刷';
            var ext = String(file.name || '').split('.').pop().toLowerCase();

            if (ext === 'json') {
                var text = await readFileText(file);
                var config = JSON.parse(text);
                return await this.buildBrushFromJson(config, name);
            }

            if (ext === 'png' || ext === 'webp' || ext === 'svg' || /^image\//.test(file.type || '')) {
                if (ext === 'svg') {
                    var svgText = await readFileText(file);
                    if (/<script|onload\s*=|href\s*=\s*["']https?:/i.test(svgText)) {
                        throw new Error('SVG 包含脚本或外部资源，已拒绝');
                    }
                    var svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText);
                    return await this.buildStampBrush(svgUrl, name);
                }
                var dataUrl = await readFileDataUrl(file);
                return await this.buildStampBrush(dataUrl, name);
            }

            throw new Error('不支持的笔刷格式');
        },

        async buildBrushFromJson(config, fallbackName) {
            if (!config || typeof config !== 'object') throw new Error('JSON 格式不对');

            var engines = ['pen', 'marker', 'highlighter', 'chalk', 'crayon', 'spray', 'ink', 'stamp'];
            var engine = engines.indexOf(config.type) >= 0 ? config.type : (config.tip ? 'stamp' : 'pen');
            var name = String(config.name || fallbackName || '自定义笔刷').slice(0, 24);

            var tip = '';
            if (engine === 'stamp') {
                tip = String(config.tip || '');
                if (!/^data:image\/(png|webp|svg\+xml)[;,]/i.test(tip)) {
                    throw new Error('stamp 笔刷需要 data:image/png、webp 或 svg+xml 的 tip');
                }
                if (tip.length > MAX_TIP_CHARS) throw new Error('笔尖图片太大');
                await loadImage(tip);
            }

            var brush = {
                id: randId('cb_'),
                name: name,
                engine: engine,
                size: clamp(Number(config.size) || (engine === 'stamp' ? 48 : 12), 2, 160),
                opacity: clamp(Number(config.opacity) || .9, .03, 1),
                spacing: clamp(Number(config.spacing) || .32, .05, 2),
                jitter: clamp(Number(config.jitter) || 0, 0, 1),
                rotation: ['fixed', 'random', 'follow'].indexOf(config.rotation) >= 0 ? config.rotation : 'fixed',
                tint: config.tint !== false,
                tip: tip
            };

            if (tip) {
                this._brushImages.set(brush.id, await loadImage(tip));
            }

            return brush;
        },

        async buildStampBrush(dataUrl, name) {
            if (!/^data:image\//i.test(dataUrl)) throw new Error('不是图片');
            if (dataUrl.length > MAX_TIP_CHARS) throw new Error('笔尖图片太大');

            var img = await loadImage(dataUrl);
            if (!img.naturalWidth || img.naturalHeight > 2048 || img.naturalWidth > 2048) {
                throw new Error('图片尺寸过大');
            }

            var brush = {
                id: randId('cb_'),
                name: String(name || '图案笔').slice(0, 24),
                engine: 'stamp',
                size: 48,
                opacity: .9,
                spacing: .32,
                jitter: 0,
                rotation: 'fixed',
                tint: true,
                tip: dataUrl
            };

            this._brushImages.set(brush.id, img);
            return brush;
        },

        openDB() {
            if (this._dbPromise) return this._dbPromise;

            this._dbPromise = new Promise(function (resolve, reject) {
                if (typeof indexedDB === 'undefined') {
                    reject(new Error('浏览器不支持 IndexedDB'));
                    return;
                }

                var req = indexedDB.open(DB_NAME, DB_VERSION);
                req.onupgradeneeded = function () {
                    var db = req.result;
                    if (!db.objectStoreNames.contains(DB_STORE)) {
                        db.createObjectStore(DB_STORE, { keyPath: 'id' });
                    }
                };
                req.onsuccess = function () { resolve(req.result); };
                req.onerror = function () {
                    resolve(null);
                };
            });

            return this._dbPromise;
        },

        async loadCustomBrushes() {
            this._customBrushes = [];
            this._brushImages.clear();

            var db = await this.openDB().catch(function () { return null; });
            if (!db) return;

            var records = await new Promise(function (resolve) {
                var tx = db.transaction(DB_STORE, 'readonly');
                var req = tx.objectStore(DB_STORE).getAll();
                req.onsuccess = function () { resolve(req.result || []); };
                req.onerror = function () { resolve([]); };
            });

            for (var i = 0; i < records.length && i < MAX_CUSTOM_BRUSHES; i++) {
                var record = records[i];
                if (!record || !record.id) continue;

                var brush = {
                    id: record.id,
                    name: String(record.name || '自定义笔刷').slice(0, 24),
                    engine: record.engine || 'stamp',
                    size: clamp(Number(record.size) || 24, 2, 160),
                    opacity: clamp(Number(record.opacity) || .9, .03, 1),
                    spacing: clamp(Number(record.spacing) || .32, .05, 2),
                    jitter: clamp(Number(record.jitter) || 0, 0, 1),
                    rotation: record.rotation || 'fixed',
                    tint: record.tint !== false,
                    tip: record.tip || ''
                };

                if (brush.engine === 'stamp' && brush.tip) {
                    try {
                        this._brushImages.set(brush.id, await loadImage(brush.tip));
                    } catch (err) {
                        continue;
                    }
                }

                this._customBrushes.push(brush);
            }

            if (!this.getBrush(this._brushId)) this._brushId = 'pen';
            this.updateBrushLabel();
        },

        async saveCustomBrushes() {
            var db = await this.openDB().catch(function () { return null; });
            if (!db) return;

            var records = this._customBrushes.map(function (b) {
                return {
                    id: b.id,
                    name: b.name,
                    engine: b.engine,
                    size: b.size,
                    opacity: b.opacity,
                    spacing: b.spacing,
                    jitter: b.jitter,
                    rotation: b.rotation,
                    tint: b.tint,
                    tip: b.tip || ''
                };
            });

            await new Promise(function (resolve) {
                var tx = db.transaction(DB_STORE, 'readwrite');
                var store = tx.objectStore(DB_STORE);
                store.clear();
                records.forEach(function (r) { store.put(r); });
                tx.oncomplete = resolve;
                tx.onerror = resolve;
                tx.onabort = resolve;
            });
        },

        deleteBrush(id) {
            var brush = this.getBrush(id);
            if (!brush || BUILTIN_BRUSHES.some((b) => b.id === id)) return;

            var used = this._wall.actions.some((a) => a.kind === 'stroke' && a.brushId === id);
            if (used) {
                this.toast('这个笔刷已经画在墙上，不能删除');
                return;
            }

            if (!confirm('删除自定义笔刷「' + brush.name + '」？')) return;

            this._customBrushes = this._customBrushes.filter((b) => b.id !== id);
            this._brushImages.delete(id);
            this._stampCache.forEach(function (value, key) {
                if (key.indexOf(id + '|') === 0) this._stampCache.delete(key);
            }.bind(this));

            this.saveCustomBrushes();
            if (this._brushId === id) this.setBrush('pen');
            this.renderBrushPanel();
            this.toast('已删除笔刷');
        },

        renderBrushPanel() {
            if (!this.el.brushGrid) return;

            var self = this;
            this.el.brushGrid.innerHTML = '';

            var all = BUILTIN_BRUSHES.concat(this._customBrushes);

            all.forEach(function (brush) {
                var card = document.createElement('div');
                card.className = 'pain-wall-brush-card' + (brush.id === self._brushId ? ' active' : '');
                card.title = brush.name;

                var canvas = document.createElement('canvas');
                canvas.className = 'pain-wall-brush-preview';
                canvas.width = 152;
                canvas.height = 60;

                var meta = document.createElement('span');
                meta.className = 'pain-wall-brush-meta';

                var name = document.createElement('span');
                name.className = 'pain-wall-brush-card-name';
                name.textContent = brush.name;

                var tag = document.createElement('span');
                tag.className = 'pain-wall-brush-card-tag';
                tag.textContent = BUILTIN_BRUSHES.some((b) => b.id === brush.id)
                    ? '内置'
                    : (brush.engine === 'stamp' ? '图片笔尖' : '自定义');

                meta.appendChild(name);
                meta.appendChild(tag);
                card.appendChild(canvas);
                card.appendChild(meta);

                if (!BUILTIN_BRUSHES.some((b) => b.id === brush.id)) {
                    var del = document.createElement('button');
                    del.type = 'button';
                    del.className = 'pain-wall-brush-del';
                    del.textContent = '×';
                    del.title = '删除这个笔刷';
                    del.addEventListener('click', function (e) {
                        e.stopPropagation();
                        self.deleteBrush(brush.id);
                    });
                    card.appendChild(del);
                }

                card.addEventListener('click', function () {
                    self.setBrush(brush.id);
                    self.el.brushPanel.hidden = true;
                });

                self.el.brushGrid.appendChild(card);
                requestAnimationFrame(function () { self.drawBrushPreview(canvas, brush); });
            });
        },

        drawBrushPreview(canvas, brush) {
            var ctx = canvas.getContext('2d');
            if (!ctx) return;

            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.scale(2, 2);
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';

            var points = [6, 21, 18, 9, 31, 19, 45, 8, 57, 18];
            var action = {
                brushId: brush.id,
                color: '#6b7280',
                size: Math.min(14, Math.max(3, (brush.size || 8) * .45)),
                opacity: Math.min(1, Math.max(.35, brush.opacity || .9)),
                seed: 17,
                points: points
            };

            this.renderStroke(ctx, points, action, brush);
        },

        downloadSampleBrush() {
            var example = {
                name: '我的粉笔',
                type: 'chalk',
                size: 16,
                opacity: 0.8,
                jitter: 0.35
            };

            var blob = new Blob([JSON.stringify(example, null, 2)], { type: 'application/json' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = 'painwall-brush-example.json';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
        },

        // ----------------------------------------------------------
        // 撤销
        // ----------------------------------------------------------

        undo() {
            if (this._draw || this._erase) return;

            var group = this._undoStack.pop();
            if (!group || !group.length) {
                this.toast('这次打开后还没有可撤销的操作');
                return;
            }

            var remove = new Set(group);

            this._wall.actions.forEach(function (a) {
                if (a.kind === 'note' && remove.has(a.id)) {
                    // 便签被撤销时，连同它的手写笔画一起收掉
                }
            });

            this._wall.actions = this._wall.actions.filter(function (a) {
                if (remove.has(a.id)) return false;
                if (a.kind === 'erase' && remove.has(a.target)) return false;
                if (a.kind === 'stroke' && a.noteId && remove.has(a.noteId)) return false;
                return true;
            });

            this.redraw();
            this._dirty = true;
            this.scheduleSave();
            this.toast('已撤销');
        },

        // ----------------------------------------------------------
        // 管理员
        // ----------------------------------------------------------

        toggleAdminPanel() {
            var willOpen = this.el.adminPanel.hidden;
            this.el.brushPanel.hidden = true;
            this.el.adminPanel.hidden = !willOpen;

            if (willOpen) {
                this._adminVerified = false;
                this.el.adminGate.hidden = false;
                this.el.adminActions.hidden = true;
                this.el.adminNote.textContent = '';
                this.el.adminNote.className = 'pain-wall-admin-note';
                this.el.adminPwd.value = '';
                setTimeout(() => this.el.adminPwd?.focus(), 50);
            } else {
                this.closeAdminPanel();
            }
        },

        closeAdminPanel() {
            this.el.adminPanel.hidden = true;
            this._adminVerified = false;
            this.el.adminGate.hidden = false;
            this.el.adminActions.hidden = true;
            this.el.adminNote.textContent = '';
            this.el.adminPwd.value = '';
        },

        async unlockAdmin() {
            var plaza = App.Plaza;
            var pwd = this.el.adminPwd.value;

            if (!plaza || !plaza.verifyAdminPassword) {
                this.setAdminNote('管理员模块未加载', true);
                return;
            }

            if (!plaza.hasAdmin()) {
                this.setAdminNote('还没有设置管理员密码，请先到「管理员」页设置', true);
                return;
            }

            if (!pwd.trim()) {
                this.setAdminNote('请输入管理员密码', true);
                return;
            }

            this.el.adminUnlock.disabled = true;
            this.el.adminUnlock.textContent = '验证中…';
            this.setAdminNote('');

            var result;
            try {
                result = await plaza.verifyAdminPassword(pwd);
            } catch (err) {
                console.error('[PainWall] 管理员密码校验失败:', err);
                result = { ok: false, reason: 'error' };
            }

            this.el.adminUnlock.disabled = false;
            this.el.adminUnlock.textContent = '验证';
            this.el.adminPwd.value = '';

            if (!result || !result.ok) {
                if (result && result.reason === 'locked') this.setAdminNote('输错次数太多，请等 30 秒再试', true);
                else if (result && result.reason === 'noadmin') this.setAdminNote('还没有设置管理员密码', true);
                else if (result && result.reason === 'error') this.setAdminNote('当前浏览器不支持密码校验', true);
                else this.setAdminNote('管理员密码不正确', true);
                return;
            }

            this._adminVerified = true;
            this.el.adminGate.hidden = true;
            this.el.adminActions.hidden = false;
        },

        setAdminNote(text, error) {
            this.el.adminNote.textContent = text || '';
            this.el.adminNote.className = 'pain-wall-admin-note' + (error ? ' error' : '');
        },

        exportPng() {
            if (!this._adminVerified) return;

            var canvas = document.createElement('canvas');
            canvas.width = DESIGN_W;
            canvas.height = DESIGN_H;
            var ctx = canvas.getContext('2d');
            if (!ctx) return;

            this.drawWallBackground(ctx);
            this.renderActions(ctx);

            var stamp = new Date();
            var pad = function (n) { return String(n).padStart(2, '0'); };
            var name = '痛墙-' + stamp.getFullYear() + pad(stamp.getMonth() + 1) + pad(stamp.getDate()) +
                '-' + pad(stamp.getHours()) + pad(stamp.getMinutes()) + '.png';

            canvas.toBlob(function (blob) {
                if (!blob) return;
                var url = URL.createObjectURL(blob);
                var a = document.createElement('a');
                a.href = url;
                a.download = name;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
            }, 'image/png');
        },

        drawWallBackground(ctx) {
            var g = ctx.createLinearGradient(0, 0, DESIGN_W, DESIGN_H);
            g.addColorStop(0, '#c08f5e');
            g.addColorStop(.44, '#a97445');
            g.addColorStop(1, '#8c5a31');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);

            var light = ctx.createRadialGradient(
                DESIGN_W * .28, DESIGN_H * .18, 40,
                DESIGN_W * .28, DESIGN_H * .18, DESIGN_W * .62
            );
            light.addColorStop(0, 'rgba(255,255,255,.16)');
            light.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = light;
            ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);

            var shade = ctx.createRadialGradient(
                DESIGN_W * .78, DESIGN_H * .86, 60,
                DESIGN_W * .78, DESIGN_H * .86, DESIGN_W * .66
            );
            shade.addColorStop(0, 'rgba(0,0,0,.15)');
            shade.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = shade;
            ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
        },

        clearWall() {
            if (!this._adminVerified) return;

            if (!this.wallHasContent()) {
                this.toast('墙面已经是空的');
                return;
            }

            if (!confirm('清空整面痛墙？所有涂鸦和便签都会被删除。')) return;

            this.cancelDraw();
            this.cancelErase();
            clearTimeout(this._saveTimer);
            this._saveTimer = null;
            this._pendingRemote = null;
            this._bboxCache.clear();
            this._wall.epoch += 1;
            this._wall.actions = [];
            this._wall.updatedAt = Date.now();
            this._wall.revision += 1;
            this._undoStack = [];
            this._noteMode = null;
            this.updateNoteBar();
            this._dirty = true;

            this.redraw();
            this.saveNow(true);
            this.closeAdminPanel();
            this.toast('墙面已清空');
            this.updateSaveStatus();
        },

        wallHasContent() {
            return this.hasVisibleContent();
        },

        // ----------------------------------------------------------
        // 偏好 / 提示
        // ----------------------------------------------------------

        savePrefs() {
            try {
                localStorage.setItem(PREFS_KEY, JSON.stringify({
                    brushId: this._brushId,
                    color: this._color,
                    sizeScale: this._sizeScale
                }));
            } catch (err) { /* ignore */ }
        },

        restorePrefs() {
            try {
                var raw = localStorage.getItem(PREFS_KEY);
                if (!raw) return;
                var p = JSON.parse(raw);
                if (p && isHexColor(p.color)) this._color = p.color;
                if (p && Number.isFinite(Number(p.sizeScale))) {
                    this._sizeScale = clamp(Number(p.sizeScale), .5, 2.5);
                }
                if (p && typeof p.brushId === 'string') this._brushId = p.brushId;
            } catch (err) { /* ignore */ }

            if (this.el.size) this.el.size.value = String(this._sizeScale);
        },

        toast(text) {
            var stage = this.el.stage;
            if (!stage) return;

            var el = stage.querySelector('.pain-wall-toast');
            if (!el) {
                el = document.createElement('div');
                el.className = 'pain-wall-toast';
                stage.appendChild(el);
            }

            el.textContent = text;
            el.classList.add('show');
            clearTimeout(this._toastTimer);
            this._toastTimer = setTimeout(function () {
                el.classList.remove('show');
            }, 2000);
        }
    };

    function NOTES_PAPER(id) {
        return NOTE_PAPERS.find(function (p) { return p.id === id; }) || NOTE_PAPERS[0];
    }
})();
