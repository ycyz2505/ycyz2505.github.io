// ============================================================
// 生日祝福：日期、事件、默认主题主页面、生日歌、拍照、留言
//
// 数据入口见 store.js：
//   birthdayProfiles / birthdayEvents / birthdayMessages / birthdayPhotos / birthdayAudit
// 照片本体按单张 JSON 存到本地服务 data 目录（不改 LocalDataServer.exe）。
// ============================================================

window.App = window.App || {};

(function () {
    'use strict';

    var App = window.App;
    var MAX_MESSAGE = 120;
    var MAX_SIGNED_MESSAGES = 5;
    var MAX_ANON_MESSAGES = 20;
    var MAX_PHOTOS = 30;

    var THEMES = [
        { id: 'default', name: '默认 · 黑板生日会' },
        {
            id: 'football',
            name: '足球 · 绿茵看台',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'badminton',
            name: '羽毛球 · 羽你同庆',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'anime',
            name: '二次元 · 夜空放映厅',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'math',
            name: '数学 · 草稿纸上的证明',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'space',
            name: '宇宙 · 星轨',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'ocean',
            name: '海洋 · 潮汐',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'music',
            name: '音乐 · 黑胶生日会',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'pixel',
            name: '像素 · 8-bit 生日',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'cat',
            name: '猫 · 猫的生日会',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'art',
            name: '美术 · 画室里的生日',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'sakura',
            name: '樱花 · 花见',
            cake: 'images/birthday/default/cake.jpg'
        },
        {
            id: 'minimal',
            name: '极简 · 留白',
            cake: 'images/birthday/default/cake.jpg'
        }
    ];

    var SONGS = [
        {
            id: 'happy',
            title: '祝你生日快乐（伴奏）',
            audio: 'sounds/birthday/happy-birthday-orchestral.mp3',
            lrc: 'sounds/birthday/happy-birthday.lrc'
        },
        {
            id: 'short',
            title: '生日快乐 · 短版',
            audio: 'sounds/birthday/happy-birthday.ogg',
            lrc: 'sounds/birthday/happy-birthday-short.lrc'
        }
    ];

    var STICKERS = ['🎩', '🐰', '👑', '❤️', '⭐', '🎉', '😎', '🎂'];

    function esc(value) {
        return String(value === undefined || value === null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function pad(n) {
        return String(n).padStart(2, '0');
    }

    function dayKey(date) {
        return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
    }

    function parseMMDD(value) {
        var m = /^(\d{1,2})-(\d{1,2})$/.exec(String(value || ''));
        return m ? { month: Number(m[1]), day: Number(m[2]) } : null;
    }

    function formatMD(value) {
        var p = parseMMDD(value);
        return p ? p.month + '月' + p.day + '日' : '';
    }

    function randId(prefix) {
        return (prefix || 'bd_') + Date.now().toString(36) + '_' +
            Math.random().toString(36).slice(2, 7);
    }

    function safeName(value) {
        return String(value || '').replace(/[^0-9a-zA-Z_-]/g, '_').slice(0, 40);
    }

    App.Birthday = {
        THEMES: THEMES,
        SONGS: SONGS,
        STICKERS: STICKERS,
        MAX_MESSAGE: MAX_MESSAGE,
        MAX_PHOTOS: MAX_PHOTOS,

        el: {},
        current: null,
        _inited: false,
        _greetingTimer: null,
        _audio: null,
        _lyrics: [],
        _lyricStyle: 'center',
        _songIndex: 0,
        _photo: null,
        _photoStream: null,
        _captured: null,
        _stickers: [],
        _selectedSticker: -1,
        _messageBusy: false,
        _messageDialog: null,
        _refreshTimer: null,

        init() {
            this.el.modal = document.getElementById('birthdayModal');
            this.el.page = document.getElementById('birthdayPage');
            this.el.greeting = document.getElementById('birthdayGreeting');
            this.el.entry = document.getElementById('birthdayEntry');
            this.el.entryDesc = document.getElementById('birthdayEntryDesc');
            this.el.albumEntry = document.getElementById('birthdayAlbumEntry');

            if (!this.el.modal || !this.el.page) return;
            this._inited = true;

            this.el.entry?.addEventListener('click', () => this.openTodayPicker());
            this.el.albumEntry?.addEventListener('click', () => App.BirthdayAlbum?.open());
            this.el.greeting?.addEventListener('click', () => this.openTodayPicker());
            this.el.modal.addEventListener('click', (e) => this.handleAction(e));

            this.syncProfiles();
            this.updateGreeting();
            this.refreshEntry();

            var self = this;
            this._refreshTimer = setInterval(function () {
                self.updateGreeting();
                self.refreshEntry();
            }, 60000);
        },

        now() {
            return App.Utils && App.Utils.now ? App.Utils.now() : new Date();
        },

        today() {
            return dayKey(this.now());
        },

        // ----------------------------------------------------------
        // 设置 / 年份推算
        // ----------------------------------------------------------

        setting(key, fallback) {
            if (!App.Store) return fallback;
            var value = App.Store.getSetting(key);
            return value === undefined ? fallback : value;
        },

        classYears() {
            return {
                early: Number(this.setting('classBirthYearEarly', 2009)) || 2009,
                late: Number(this.setting('classBirthYearLate', 2010)) || 2010
            };
        },

        inferYear(mmdd) {
            var p = parseMMDD(mmdd);
            if (!p) return 0;
            var years = this.classYears();
            if (p.month < 9 || (p.month === 9 && p.day <= 1)) return years.late;
            return years.early;
        },

        studentBirthday(st) {
            return App.Plaza ? App.Plaza.birthdayForDisplay(st) : String(st && st.birthday || '');
        },

        studentYear(st) {
            if (!st) return 0;
            var explicit = App.Plaza && App.Plaza.birthYearForDisplay
                ? App.Plaza.birthYearForDisplay(st)
                : Number(st.birthYear) || 0;
            if (explicit) return explicit;
            return this.inferYear(this.studentBirthday(st));
        },

        // ----------------------------------------------------------
        // 启用 / 档案
        // ----------------------------------------------------------

        profilesData() {
            var data = App.Store ? App.Store.get('birthdayProfiles') : null;
            return data && data.profiles && typeof data.profiles === 'object'
                ? { version: 1, profiles: data.profiles }
                : { version: 1, profiles: {} };
        },

        saveProfiles(profiles) {
            if (!App.Store) return;
            App.Store.set('birthdayProfiles', { version: 1, profiles: profiles });
        },

        // 公开生日直接从广场学生数据推导；隐藏生日只使用本人 opt-in 的档案。
        syncProfiles() {
            if (!App.Plaza || !App.Plaza.students) return this.profilesData().profiles;

            var data = this.profilesData();
            var next = Object.assign({}, data.profiles);
            var students = App.Plaza.students(true);
            var ids = {};
            var plazaChanged = false;

            students.forEach(function (st) {
                if (st.archived) return;
                ids[st.id] = true;
                var themeId = st.birthdayThemeId || 'default';

                if (st.birthdayVisible !== false) {
                    var birthday = String(st.birthday || '');
                    // 旧数据只有月日：按本班出生年份自动补一次年份并落盘。
                    if (birthday && !Number(st.birthYear)) {
                        var inferred = this.inferYear(birthday);
                        if (inferred) {
                            st.birthYear = inferred;
                            plazaChanged = true;
                        }
                    }
                    var year = this.studentYear(st);
                    if (birthday && year) {
                        var enabled = st.birthdayFeatureEnabled !== false;
                        var prev = data.profiles[st.id];
                        if (prev &&
                            prev.birthday === birthday &&
                            Number(prev.birthYear) === Number(year) &&
                            prev.enabled === enabled &&
                            prev.themeId === themeId &&
                            prev.source === 'plaza') {
                            // 内容没变就保留原对象，避免每次刷新都重写 birthdayProfiles
                            next[st.id] = prev;
                        } else {
                            next[st.id] = {
                                studentId: st.id,
                                birthday: birthday,
                                birthYear: year,
                                enabled: enabled,
                                themeId: themeId,
                                source: 'plaza',
                                updatedAt: Date.now()
                            };
                        }
                    } else {
                        delete next[st.id];
                    }
                } else if (next[st.id]) {
                    var hiddenProfile = next[st.id];
                    hiddenProfile.enabled = st.birthdayFeatureEnabled === true;
                    hiddenProfile.themeId = themeId;
                    if (!Number(hiddenProfile.birthYear) && hiddenProfile.birthday) {
                        hiddenProfile.birthYear = this.inferYear(hiddenProfile.birthday);
                    }
                }
            }, this);

            Object.keys(next).forEach(function (id) {
                if (!ids[id]) delete next[id];
            });

            if (plazaChanged) App.Plaza.save();
            if (JSON.stringify(data.profiles) !== JSON.stringify(next)) {
                this.saveProfiles(next);
            }
            return next;
        },

        profileOf(studentId) {
            var profiles = this.syncProfiles();
            return profiles[studentId] || null;
        },

        // 个人空间保存开关/主题。隐藏生日开启时需要本人已登录、能解出生日年份。
        async setStudentFeature(st, enabled, themeId, taskbarGreeting) {
            if (!st) return { ok: false, reason: 'notfound' };

            var birthday = this.studentBirthday(st);
            var year = this.studentYear(st);
            var nextTheme = String(themeId || st.birthdayThemeId || 'default');

            if (enabled && !birthday) {
                return { ok: false, reason: 'nobirthday' };
            }
            if (enabled && !year && birthday) {
                year = this.inferYear(birthday);
            }
            if (enabled && !year) {
                return { ok: false, reason: 'noyear' };
            }

            var prevEnabled = st.birthdayFeatureEnabled;
            var prevTheme = st.birthdayThemeId;
            var prevTaskbar = st.birthdayTaskbarGreeting;
            st.birthdayFeatureEnabled = !!enabled;
            st.birthdayThemeId = nextTheme;
            if (typeof taskbarGreeting === 'boolean') {
                st.birthdayTaskbarGreeting = taskbarGreeting;
            }

            if (enabled && st.birthdayVisible === false) {
                if (!birthday) {
                    var read = await App.Plaza.readBirthdayOf(st);
                    birthday = String(read || '');
                }
                year = this.studentYear(st) || this.inferYear(birthday);
                if (!birthday || !year) {
                    st.birthdayFeatureEnabled = prevEnabled;
                    st.birthdayThemeId = prevTheme;
                    st.birthdayTaskbarGreeting = prevTaskbar;
                    return { ok: false, reason: 'notlogin' };
                }

                var profiles = this.profilesData();
                profiles.profiles[st.id] = {
                    studentId: st.id,
                    birthday: birthday,
                    birthYear: year,
                    enabled: true,
                    themeId: nextTheme,
                    source: 'opt-in',
                    updatedAt: Date.now()
                };
                this.saveProfiles(profiles.profiles);
            }

            if (App.Plaza) App.Plaza.save();
            this.syncProfiles();
            this.updateGreeting();
            this.refreshEntry();
            return { ok: true };
        },

        // 管理员“解密一次”入口：把隐藏生日读成明文档案，并默认启用生日页。
        // 广场里的生日仍然保持隐藏；明文只写入生日功能自己的 profiles。
        async enableAllHidden() {
            if (!App.Plaza || !App.Plaza.adminUnlocked) {
                return { ok: false, reason: 'noadmin', count: 0, skipped: 0 };
            }

            await App.Plaza.warmSecrets();

            var profiles = this.profilesData();
            var count = 0;
            var skipped = 0;
            var students = App.Plaza.students(true);

            students.forEach(function (st) {
                if (!st || st.archived || st.birthdayVisible !== false || !st.secret) return;
                if (!App.Plaza.canReadBirthday(st)) {
                    skipped++;
                    return;
                }

                var birthday = App.Plaza.birthdayForDisplay(st);
                var year = App.Plaza.birthYearForDisplay(st) || this.inferYear(birthday);
                if (!birthday || !year) {
                    skipped++;
                    return;
                }

                st.birthdayFeatureEnabled = true;
                profiles.profiles[st.id] = {
                    studentId: st.id,
                    birthday: birthday,
                    birthYear: year,
                    enabled: true,
                    themeId: st.birthdayThemeId || 'default',
                    source: 'admin-opt-in',
                    updatedAt: Date.now()
                };
                count++;
            }, this);

            if (count) {
                this.saveProfiles(profiles.profiles);
                App.Plaza.save();
                this.syncProfiles();
                this.updateGreeting();
                this.refreshEntry();
                this.audit('birthday.enableHidden', '管理员解密并启用 ' + count + ' 个隐藏生日', {
                    details: { skipped: skipped }
                });
            }

            return { ok: true, count: count, skipped: skipped };
        },

        // ----------------------------------------------------------
        // 生日事件
        // ----------------------------------------------------------

        eventsData() {
            var data = App.Store ? App.Store.get('birthdayEvents') : null;
            return data && data.events && typeof data.events === 'object'
                ? { version: 1, events: data.events }
                : { version: 1, events: {} };
        },

        saveEvents(events) {
            if (!App.Store) return;
            App.Store.set('birthdayEvents', { version: 1, events: events });
        },

        eventId(studentId, year) {
            return studentId + ':' + year;
        },

        ensureEvent(profile, year) {
            var data = this.eventsData();
            var id = this.eventId(profile.studentId, year);
            var birthday = parseMMDD(profile.birthday);
            if (!birthday) return null;

            var actualDate = year + '-' + pad(birthday.month) + '-' + pad(birthday.day);
            var event = data.events[id];

            if (!event) {
                event = {
                    id: id,
                    studentId: profile.studentId,
                    eventYear: year,
                    actualDate: actualDate,
                    celebrateDate: actualDate,
                    candleBlown: false,
                    blownAt: 0,
                    celebrateOverridden: false,
                    themeId: profile.themeId || 'default'
                };
                data.events[id] = event;
                this.saveEvents(data.events);
            } else {
                var changed = false;
                if (event.actualDate !== actualDate) { event.actualDate = actualDate; changed = true; }
                if (!event.celebrateDate) { event.celebrateDate = actualDate; changed = true; }
                if (!event.celebrateOverridden && event.celebrateDate !== actualDate) {
                    event.celebrateDate = actualDate;
                    changed = true;
                }
                if (event.themeId !== (profile.themeId || 'default')) { event.themeId = profile.themeId || 'default'; changed = true; }
                if (changed) this.saveEvents(data.events);
            }
            return event;
        },

        todayEvents() {
            var profiles = this.syncProfiles();
            var now = this.now();
            var today = dayKey(now);
            var year = now.getFullYear();
            var eventsData = this.eventsData().events;
            var result = [];
            var seen = {};

            Object.keys(profiles).forEach(function (id) {
                var profile = profiles[id];
                if (!profile || !profile.enabled) return;
                var p = parseMMDD(profile.birthday);
                if (!p) return;

                var actualDate = year + '-' + pad(p.month) + '-' + pad(p.day);
                var existing = eventsData[this.eventId(id, year)];
                var celebrate = existing ? existing.celebrateDate : actualDate;

                if (celebrate === today) {
                    var event = this.ensureEvent(profile, year);
                    if (event) {
                        result.push({
                            profile: profile,
                            event: event,
                            age: this.eventAge(profile, event),
                            student: App.Plaza.getById(id)
                        });
                        seen[event.id] = true;
                    }
                }
            }, this);

            // 管理员把庆祝日改到今天的补办场次
            Object.keys(eventsData).forEach(function (id) {
                var ev = eventsData[id];
                if (!ev || ev.celebrateDate !== today || seen[id]) return;
                var profile = profiles[ev.studentId];
                if (!profile || !profile.enabled) return;
                result.push({
                    profile: profile,
                    event: ev,
                    age: this.eventAge(profile, ev),
                    student: App.Plaza.getById(ev.studentId)
                });
                seen[id] = true;
            }, this);

            result.sort(function (a, b) {
                return a.event.celebrateDate.localeCompare(b.event.celebrateDate) ||
                    String(a.profile.studentId).localeCompare(String(b.profile.studentId));
            });
            return result;
        },

        eventAge(profile, event) {
            var year = Number(event && event.eventYear) || this.now().getFullYear();
            var age = year - (Number(profile && profile.birthYear) || 0);
            return age > 0 && age < 150 ? age : 0;
        },

        eventById(id) {
            var events = this.eventsData().events;
            var event = events[id];
            if (!event) return null;
            var profile = this.profileOf(event.studentId);
            if (!profile) return null;
            var st = App.Plaza ? App.Plaza.getById(event.studentId) : null;
            if (!st) return null;
            return { event: event, profile: profile, student: st, age: this.eventAge(profile, event) };
        },

        setCandleBlown(event, blown) {
            if (!event) return;
            var data = this.eventsData();
            var target = data.events[event.id];
            if (!target) return;
            target.candleBlown = !!blown;
            target.blownAt = blown ? Date.now() : 0;
            this.saveEvents(data.events);
            event.candleBlown = target.candleBlown;
        },

        restoreCandle(event) {
            if (!event) return;
            this.setCandleBlown(event, false);
            this.audit('birthday.restoreCandle', '恢复生日蜡烛', {
                studentId: event.studentId,
                eventId: event.id
            });
        },

        setCelebrateDate(studentId, year, date) {
            var profile = this.profileOf(studentId);
            if (!profile) return { ok: false, reason: 'noprofile' };
            var event = this.ensureEvent(profile, year);
            if (!event) return { ok: false, reason: 'nobirthday' };
            event.celebrateDate = String(date || event.actualDate);
            event.celebrateOverridden = event.celebrateDate !== event.actualDate;
            var data = this.eventsData();
            data.events[event.id] = event;
            this.saveEvents(data.events);
            this.audit('birthday.changeDate', '修改生日庆祝日期为 ' + event.celebrateDate, {
                studentId: studentId,
                eventId: event.id
            });
            this.updateGreeting();
            this.refreshEntry();
            return { ok: true, event: event };
        },

        // ----------------------------------------------------------
        // 留言
        // ----------------------------------------------------------

        messagesData() {
            var data = App.Store ? App.Store.get('birthdayMessages') : null;
            return data && Array.isArray(data.items)
                ? { version: 1, items: data.items }
                : { version: 1, items: [] };
        },

        saveMessages(items) {
            if (!App.Store) return;
            App.Store.set('birthdayMessages', { version: 1, items: items.slice(0, 3000) });
        },

        messagesFor(eventId) {
            return this.messagesData().items
                .filter(function (m) { return m.eventId === eventId; })
                .sort(function (a, b) { return a.ts - b.ts; });
        },

        addMessage(eventId, text, options) {
            var value = String(text || '').trim();
            if (!value) return { ok: false, reason: 'empty' };
            if (value.length > MAX_MESSAGE) return { ok: false, reason: 'long' };

            var data = this.messagesData();
            var items = data.items;
            var eventIdSafe = String(eventId || '');
            var signed = !(options && options.anonymous);
            var authorId = signed ? String(options && options.authorId || '') : '';

            if (signed) {
                if (!authorId) return { ok: false, reason: 'noauthor' };
                var count = items.filter(function (m) {
                    return m.eventId === eventIdSafe && m.authorId === authorId;
                }).length;
                if (count >= MAX_SIGNED_MESSAGES) return { ok: false, reason: 'limit' };
            } else {
                var anonCount = items.filter(function (m) {
                    return m.eventId === eventIdSafe && m.anonymous;
                }).length;
                if (anonCount >= MAX_ANON_MESSAGES) return { ok: false, reason: 'limit' };
            }

            var item = {
                id: randId('bm_'),
                eventId: eventIdSafe,
                text: value,
                anonymous: !signed,
                authorId: authorId,
                authorName: signed ? String(options && options.authorName || '') : '匿名',
                displayMode: signed ? (options && options.displayMode) || 'nickname' : 'anonymous',
                ts: Date.now()
            };

            items.push(item);
            this.saveMessages(items);
            return { ok: true, item: item };
        },

        deleteMessage(id) {
            var data = this.messagesData();
            var removed = data.items.find(function (m) { return m.id === id; });
            data.items = data.items.filter(function (m) { return m.id !== id; });
            this.saveMessages(data.items);
            if (removed) {
                this.audit('birthday.deleteMessage', '删除生日留言', {
                    eventId: removed.eventId,
                    details: { text: removed.text.slice(0, 80) }
                });
            }
        },

        // ----------------------------------------------------------
        // 操作日志
        // ----------------------------------------------------------

        operator() {
            var plaza = App.Plaza;
            if (plaza && plaza.adminUnlocked) return { studentId: null, name: '管理员' };
            var me = plaza && plaza.me ? plaza.me() : null;
            if (me) {
                var name = '';
                try { name = plaza.displayName(me) || me.nickname || me.realName || '同学'; }
                catch (e) { name = me.nickname || me.realName || '同学'; }
                return { studentId: me.id || null, name: name };
            }
            return { studentId: null, name: '未登录' };
        },

        audit(action, summary, extra) {
            if (!App.Store) return;
            var data = App.Store.get('birthdayAudit');
            var list = data && Array.isArray(data.items) ? data.items.slice() : [];
            list.unshift({
                id: randId('ba_'),
                ts: Date.now(),
                operator: this.operator(),
                action: action,
                summary: summary || '',
                details: (extra && extra.details) || {},
                studentId: (extra && extra.studentId) || '',
                eventId: (extra && extra.eventId) || ''
            });
            App.Store.set('birthdayAudit', { version: 1, items: list.slice(0, 2000) });
        },

        // ----------------------------------------------------------
        // 照片存储
        // ----------------------------------------------------------

        photosData() {
            var data = App.Store ? App.Store.get('birthdayPhotos') : null;
            return data && Array.isArray(data.items)
                ? { version: 1, items: data.items }
                : { version: 1, items: [] };
        },

        savePhotos(items) {
            if (!App.Store) return;
            App.Store.set('birthdayPhotos', { version: 1, items: items });
        },

        photosFor(eventId, publicOnly) {
            return this.photosData().items.filter(function (p) {
                return (!eventId || p.eventId === eventId) && (!publicOnly || p.public);
            }).sort(function (a, b) { return b.ts - a.ts; });
        },

        photoBase() {
            return App.Store && App.Store.baseUrl ? App.Store.baseUrl : '';
        },

        async savePhoto(event, dataUrl, meta) {
            var base = this.photoBase();
            if (!base) throw new Error('本地服务未启动，无法保存照片');

            var id = randId('bp_');
            var file = 'birthdayPhoto_' + safeName(event.studentId) + '_' +
                safeName(event.eventYear) + '_' + safeName(id);
            if (file.length > 64) file = file.slice(0, 64);

            var payload = {
                version: 1,
                eventId: event.id,
                studentId: event.studentId,
                ts: Date.now(),
                public: !!(meta && meta.public),
                width: Number(meta && meta.width) || 0,
                height: Number(meta && meta.height) || 0,
                dataUrl: dataUrl
            };

            var res = await fetch(base + '/api/data/' + encodeURIComponent(file), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (!res.ok) throw new Error('照片写入失败（HTTP ' + res.status + '）');

            var item = {
                id: id,
                eventId: event.id,
                studentId: event.studentId,
                ts: payload.ts,
                public: payload.public,
                width: payload.width,
                height: payload.height,
                file: file
            };
            var data = this.photosData();
            data.items.push(item);
            this.savePhotos(data.items);
            this.audit('birthday.savePhoto', '保存生日合照', {
                studentId: event.studentId,
                eventId: event.id,
                details: { public: item.public }
            });
            return item;
        },

        async loadPhoto(item) {
            var base = this.photoBase();
            if (!base) throw new Error('本地服务未启动');
            var res = await fetch(base + '/api/data/' + encodeURIComponent(item.file), { cache: 'no-store' });
            if (!res.ok) throw new Error('照片读取失败');
            return await res.json();
        },

        async deletePhoto(item) {
            var base = this.photoBase();
            if (base && item && item.file) {
                try {
                    await fetch(base + '/api/data/' + encodeURIComponent(item.file), { method: 'DELETE' });
                } catch (e) { /* ignore */ }
            }
            var data = this.photosData();
            data.items = data.items.filter(function (p) { return p.id !== item.id; });
            this.savePhotos(data.items);
            this.audit('birthday.deletePhoto', '删除生日照片', {
                studentId: item.studentId,
                eventId: item.eventId
            });
        },

        setPhotoPublic(item, isPublic) {
            var data = this.photosData();
            var target = data.items.find(function (p) { return p.id === item.id; });
            if (!target) return;
            target.public = !!isPublic;
            this.savePhotos(data.items);
            this.audit('birthday.photoPublic', isPublic ? '公开生日照片' : '设为私密照片', {
                studentId: item.studentId,
                eventId: item.eventId
            });
        },

        // ----------------------------------------------------------
        // 更多功能入口 / 顶部小祝福
        // ----------------------------------------------------------

        refreshEntry() {
            var events = this.todayEvents();
            var entry = this.el.entry;
            if (!entry) return;

            if (!events.length) {
                entry.hidden = true;
                return;
            }

            entry.hidden = false;
            var names = events.map(function (item) {
                return App.Plaza ? App.Plaza.displayName(item.student) : item.student.realName;
            });
            if (this.el.entryDesc) {
                this.el.entryDesc.textContent = names.join('、') + ' · 点这里进入生日页';
            }
        },

        updateGreeting() {
            var el = this.el.greeting;
            if (!el) return;

            var events = this.todayEvents().filter(function (item) {
                return item.student && item.student.birthdayTaskbarGreeting !== false;
            });
            if (!events.length) {
                el.hidden = true;
                return;
            }

            var names = events.map(function (item) {
                return App.Plaza ? App.Plaza.displayName(item.student) : item.student.realName;
            });

            el.hidden = false;
            el.textContent = names.join('、') + '，生日快乐！';
            el.title = '打开生日祝福';
        },

        openTodayPicker() {
            var events = this.todayEvents();
            if (!events.length) {
                this.toast('今天没有生日祝福');
                return;
            }
            if (events.length === 1) {
                this.openEvent(events[0].event.id);
                return;
            }

            var overlay = document.createElement('div');
            overlay.className = 'bd-picker-overlay';
            overlay.innerHTML = '<div class="bd-picker">' +
                '<div class="bd-picker-title">今天是这些同学的生日</div>' +
                events.map(function (item) {
                    var name = App.Plaza ? App.Plaza.displayName(item.student) : item.student.realName;
                    return '<button type="button" class="bd-picker-item" data-bd-pick="' +
                        esc(item.event.id) + '">' + esc(name) + '<span>' +
                        esc(formatMD(item.profile.birthday)) + ' · ' + item.age + '岁</span></button>';
                }).join('') +
                '<button type="button" class="bd-picker-close">关闭</button></div>';
            document.body.appendChild(overlay);

            overlay.addEventListener('click', (e) => {
                var pick = e.target.closest('[data-bd-pick]');
                if (pick) {
                    overlay.remove();
                    this.openEvent(pick.dataset.bdPick);
                } else if (e.target === overlay || e.target.closest('.bd-picker-close')) {
                    overlay.remove();
                }
            });
        },

        // ----------------------------------------------------------
        // 生日页
        // ----------------------------------------------------------

        openEvent(eventId) {
            var found = this.eventById(eventId);
            if (!found) {
                this.toast('找不到这场生日');
                return;
            }

            this.stopAudio();
            this.closePhotoMode();
            this.current = found;
            this.renderPage();
            this.el.modal.classList.add('active');
            this.updateGreeting();
        },

        closePage() {
            this.stopAudio();
            this.closePhotoMode();
            this.el.modal.classList.remove('active');
            this.current = null;
        },

        renderPage() {
            var found = this.current;
            if (!found) return;

            var st = found.student;
            var event = found.event;
            var age = found.age;
            var name = App.Plaza ? App.Plaza.displayName(st) : st.realName;
            var digits = String(age || '').split('');
            var blown = !!event.candleBlown;
            var messages = this.messagesFor(event.id);
            var photos = this.photosFor(event.id, true).slice(0, 6);
            var themeInfo = THEMES.find(function (item) {
                return item.id === (found.profile.themeId || event.themeId || 'default');
            }) || THEMES[0];
            var theme = themeInfo.id;
            var cake = themeInfo.cake || 'images/birthday/default/cake.jpg';

            this.el.page.innerHTML = '' +
                '<div class="bd-shell bd-theme-' + esc(theme) + '">' +
                    '<button type="button" class="bd-close" data-bd-act="close" title="关闭">&times;</button>' +
                    '<header class="bd-head">' +
                        '<div class="bd-kicker">生日快乐 · ' + esc(formatMD(found.profile.birthday)) + '</div>' +
                        '<h1 class="bd-name">' + esc(name) + '</h1>' +
                        '<div class="bd-meta">' + (age ? age + ' 岁' : '') +
                            '<span>' + esc(event.eventYear) + ' 年生日</span></div>' +
                    '</header>' +
                    '<main class="bd-main">' +
                        '<section class="bd-cake-stage" data-bd-act="cake">' +
                            '<div class="bd-polaroid">' +
                                '<img class="bd-cake-img" src="' + esc(cake) + '" alt="生日蛋糕">' +
                                '<div class="bd-cake-shade"></div>' +
                                '<div class="bd-candles' + (blown ? ' is-blown' : '') + '">' +
                                    digits.map(function (d) {
                                        return '<span class="bd-candle"><i class="bd-flame"></i><b>' + esc(d) + '</b></span>';
                                    }).join('') +
                                '</div>' +
                                '<div class="bd-tape"></div>' +
                            '</div>' +
                            '<div class="bd-cake-hint">' + (blown ? '蜡烛已经吹灭' : '点一下蛋糕，吹蜡烛') + '</div>' +
                        '</section>' +
                        '<aside class="bd-side">' +
                            '<section class="bd-player">' +
                                '<div class="bd-player-top">' +
                                    '<span class="bd-player-title">🎵 生日歌</span>' +
                                    '<select class="bd-song-select" data-bd-act="song-select">' +
                                        SONGS.map(function (song, i) {
                                            return '<option value="' + i + '"' + (i === this._songIndex ? ' selected' : '') + '>' +
                                                esc(song.title) + '</option>';
                                        }, this).join('') +
                                    '</select>' +
                                '</div>' +
                                '<div class="bd-player-controls">' +
                                    '<button type="button" class="bd-play" data-bd-act="play">▶</button>' +
                                    '<span class="bd-time" data-bd-time>0:00</span>' +
                                    '<input type="range" class="bd-seek" data-bd-seek min="0" max="100" value="0" step="0.1">' +
                                    '<span class="bd-time" data-bd-duration>0:00</span>' +
                                    '<input type="range" class="bd-volume" data-bd-volume min="0" max="1" step="0.01" value="0.8">' +
                                '</div>' +
                                '<div class="bd-lyrics bd-lyrics-center" data-bd-lyrics></div>' +
                                '<div class="bd-lyric-controls">' +
                                    '<span>歌词样式</span>' +
                                    '<select data-bd-act="lyric-style">' +
                                        '<option value="center"' + (this._lyricStyle === 'center' ? ' selected' : '') + '>居中大字</option>' +
                                        '<option value="scroll"' + (this._lyricStyle === 'scroll' ? ' selected' : '') + '>底部滚动</option>' +
                                        '<option value="card"' + (this._lyricStyle === 'card' ? ' selected' : '') + '>卡片式</option>' +
                                    '</select>' +
                                '</div>' +
                            '</section>' +
                            '<div class="bd-actions">' +
                                '<button type="button" class="bd-action" data-bd-act="photo">📷 拍合照</button>' +
                                '<button type="button" class="bd-action" data-bd-act="add-message">✍️ 写祝福</button>' +
                            '</div>' +
                            '<section class="bd-public-photos">' +
                                '<div class="bd-section-head"><span>公开合照</span>' +
                                    '<button type="button" data-bd-act="album">相册 ›</button></div>' +
                                '<div class="bd-photo-strip">' +
                                    (photos.length
                                        ? photos.map(function (p) {
                                            return '<button type="button" class="bd-photo" data-bd-act="photo-view" data-id="' +
                                                esc(p.id) + '"></button>';
                                        }).join('')
                                        : '<span class="bd-photo-empty">还没有公开合照</span>') +
                                '</div>' +
                            '</section>' +
                        '</aside>' +
                    '</main>' +
                    '<section class="bd-message-board">' +
                        '<div class="bd-section-head"><span>祝福留言</span>' +
                            '<button type="button" data-bd-act="add-message">＋ 写一条</button></div>' +
                        '<div class="bd-message-list">' +
                            (messages.length
                                ? messages.map(function (m) {
                                    return '<div class="bd-message">' +
                                        '<p>' + esc(m.text) + '</p>' +
                                        '<div class="bd-message-meta"><span>' + esc(m.authorName || '匿名') + '</span>' +
                                        '<time>' + esc(new Date(m.ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })) + '</time>' +
                                        '<button type="button" class="bd-message-del" data-bd-act="delete-message" data-id="' + esc(m.id) + '">管理</button></div>' +
                                    '</div>';
                                }).join('')
                                : '<div class="bd-message-empty">还没有留言，写下第一句吧。</div>') +
                        '</div>' +
                    '</section>' +
                    '<div class="bd-confirm" data-bd-confirm hidden>' +
                        '<div class="bd-confirm-card">' +
                            '<div class="bd-confirm-icon">🕯</div>' +
                            '<div class="bd-confirm-title">吹蜡烛</div>' +
                            '<p>只有寿星才能吹灭蜡烛，确定吹灭吗？</p>' +
                            '<div class="bd-confirm-actions">' +
                                '<button type="button" data-bd-act="blow-cancel">取消</button>' +
                                '<button type="button" class="primary" data-bd-act="blow-confirm">确定吹灭</button>' +
                            '</div>' +
                        '</div>' +
                    '</div>' +
                '</div>';

            this.setupAudio();
            this.renderPhotos(photos);
        },

        // ----------------------------------------------------------
        // 页面事件
        // ----------------------------------------------------------

        handleAction(e) {
            var actEl = e.target.closest('[data-bd-act]');
            if (!actEl) return;
            var act = actEl.dataset.bdAct;

            if (act === 'close') { this.closePage(); return; }
            if (act === 'cake') {
                if (this.current && !this.current.event.candleBlown) {
                    var confirm = this.el.page.querySelector('[data-bd-confirm]');
                    if (confirm) confirm.hidden = false;
                }
                return;
            }
            if (act === 'blow-cancel') {
                var box = this.el.page.querySelector('[data-bd-confirm]');
                if (box) box.hidden = true;
                return;
            }
            if (act === 'blow-confirm') {
                this.blowCandle();
                return;
            }
            if (act === 'play') { this.togglePlay(); return; }
            if (act === 'song-select') { this.selectSong(Number(actEl.value) || 0); return; }
            if (act === 'lyric-style') {
                this._lyricStyle = actEl.value;
                this.renderLyrics();
                return;
            }
            if (act === 'photo') { this.openPhotoMode(); return; }
            if (act === 'add-message') { this.openMessageDialog(); return; }
            if (act === 'delete-message') { this.adminDeleteMessage(actEl.dataset.id); return; }
            if (act === 'album') { App.BirthdayAlbum?.open(); return; }
            if (act === 'close-photo') { this.closePhotoMode(); return; }
            if (act === 'consent') { this.startCamera(); return; }
            if (act === 'consent-cancel') { this.closePhotoMode(); return; }
            if (act === 'capture') { this.capturePhoto(); return; }
            if (act === 'sticker-add') { this.addSticker(actEl.dataset.sticker); return; }
            if (act === 'sticker-bigger') { this.resizeSticker(1.15); return; }
            if (act === 'sticker-smaller') { this.resizeSticker(1 / 1.15); return; }
            if (act === 'sticker-rotate') { this.rotateSticker(); return; }
            if (act === 'sticker-remove') { this.removeSticker(); return; }
            if (act === 'photo-save') { this.savePhotoFromMode(); return; }
            if (act === 'photo-retake') { this.clearPhotoPreview(); return; }
            if (act === 'message-submit') { this.submitMessage(); return; }
            if (act === 'message-cancel') { this.closeMessageDialog(); return; }
            if (act === 'photo-view') { this.viewPhoto(actEl.dataset.id); return; }
        },

        blowCandle() {
            if (!this.current) return;
            this.setCandleBlown(this.current.event, true);
            var confirm = this.el.page.querySelector('[data-bd-confirm]');
            if (confirm) confirm.hidden = true;
            var candles = this.el.page.querySelector('.bd-candles');
            if (candles) candles.classList.add('is-blown');
            var hint = this.el.page.querySelector('.bd-cake-hint');
            if (hint) hint.textContent = '蜡烛已经吹灭';
            this.toast('生日快乐！');
        },

        // ----------------------------------------------------------
        // 生日歌 / 歌词
        // ----------------------------------------------------------

        setupAudio() {
            this.stopAudio();
            this._audio = new Audio();
            this._audio.preload = 'metadata';
            this._audio.volume = 0.8;

            var self = this;
            this._audio.addEventListener('timeupdate', function () { self.updateAudioUI(); });
            this._audio.addEventListener('loadedmetadata', function () { self.updateAudioUI(); });
            this._audio.addEventListener('ended', function () { self.updateAudioUI(true); });
            this._audio.addEventListener('error', function () {
                self.toast('这首生日歌的音频文件还没有放入 sounds/birthday/', true);
            });

            var page = this.el.page;
            var seek = page.querySelector('[data-bd-seek]');
            var volume = page.querySelector('[data-bd-volume]');

            seek?.addEventListener('input', function () {
                if (!self._audio || !Number.isFinite(self._audio.duration)) return;
                self._audio.currentTime = Number(seek.value) / 100 * self._audio.duration;
            });
            volume?.addEventListener('input', function () {
                if (self._audio) self._audio.volume = Number(volume.value);
            });

            this.selectSong(this._songIndex || 0);
        },

        selectSong(index) {
            if (!this._audio) return;
            this._songIndex = Math.max(0, Math.min(SONGS.length - 1, Number(index) || 0));
            var song = SONGS[this._songIndex];

            this._audio.pause();
            this._audio.removeAttribute('src');
            this._audio.src = song.audio;
            this._audio.load();

            this._lyrics = [];
            this.fetchLyrics(song);
            this.updateAudioUI(true);

            var select = this.el.page.querySelector('[data-bd-act="song-select"]');
            if (select) select.value = String(this._songIndex);
        },

        async fetchLyrics(song) {
            try {
                var res = await fetch(song.lrc, { cache: 'no-store' });
                if (!res.ok) throw new Error('no lrc');
                var text = await res.text();
                this._lyrics = this.parseLrc(text);
            } catch (e) {
                this._lyrics = [];
            }
            this.renderLyrics();
        },

        parseLrc(text) {
            var out = [];
            String(text || '').split(/\r?\n/).forEach(function (line) {
                var m = /^\[(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\](.*)$/.exec(line.trim());
                if (!m) return;
                var t = Number(m[1]) * 60 + Number(m[2]) + Number('0.' + (m[3] || '0'));
                var value = m[4].trim();
                if (value) out.push({ time: t, text: value });
            });
            return out;
        },

        currentLyricIndex(time) {
            var idx = -1;
            for (var i = 0; i < this._lyrics.length; i++) {
                if (this._lyrics[i].time <= time) idx = i;
                else break;
            }
            return idx;
        },

        renderLyrics() {
            var box = this.el.page.querySelector('[data-bd-lyrics]');
            if (!box) return;

            box.className = 'bd-lyrics bd-lyrics-' + this._lyricStyle;
            if (!this._lyrics.length) {
                box.innerHTML = '<div class="bd-lyric-empty">暂无歌词</div>';
                return;
            }

            var current = this._audio ? this.currentLyricIndex(this._audio.currentTime) : 0;
            if (current < 0) current = 0;

            if (this._lyricStyle === 'center') {
                var line = this._lyrics[current];
                box.innerHTML = '<div class="bd-lyric-current">' + esc(line.text) + '</div>' +
                    '<div class="bd-lyric-next">' + esc(this._lyrics[current + 1] ? this._lyrics[current + 1].text : '') + '</div>';
            } else if (this._lyricStyle === 'scroll') {
                box.innerHTML = this._lyrics.map(function (line, i) {
                    return '<div class="bd-lyric-line' + (i === current ? ' active' : '') + '">' + esc(line.text) + '</div>';
                }).join('');
                var active = box.querySelector('.active');
                if (active) box.scrollTop = active.offsetTop - box.clientHeight / 2;
            } else {
                box.innerHTML = this._lyrics.map(function (line, i) {
                    return '<div class="bd-lyric-card' + (i === current ? ' active' : '') + '">' + esc(line.text) + '</div>';
                }).join('');
            }
        },

        updateAudioUI(force) {
            if (!this._audio || !this.el.page) return;
            var btn = this.el.page.querySelector('[data-bd-act="play"]');
            var seek = this.el.page.querySelector('[data-bd-seek]');
            var time = this.el.page.querySelector('[data-bd-time]');
            var duration = this.el.page.querySelector('[data-bd-duration]');

            if (btn) btn.textContent = this._audio.paused ? '▶' : '❚❚';
            if (time) time.textContent = this.formatAudioTime(this._audio.currentTime);
            if (duration) duration.textContent = this.formatAudioTime(this._audio.duration);

            if (seek && Number.isFinite(this._audio.duration) && this._audio.duration > 0) {
                if (document.activeElement !== seek || force) {
                    seek.value = String(this._audio.currentTime / this._audio.duration * 100);
                }
            }

            if (!this._audio.paused || force) this.renderLyrics();
        },

        formatAudioTime(value) {
            if (!Number.isFinite(value) || value <= 0) return '0:00';
            var total = Math.floor(value);
            return Math.floor(total / 60) + ':' + pad(total % 60);
        },

        togglePlay() {
            if (!this._audio) return;
            if (this._audio.paused) {
                this._audio.play().catch(function () {
                    App.Birthday.toast('无法播放：请确认音频文件已放入 sounds/birthday/', true);
                });
            } else {
                this._audio.pause();
            }
            this.updateAudioUI();
        },

        stopAudio() {
            if (this._audio) {
                this._audio.pause();
                this._audio.removeAttribute('src');
                this._audio.load();
                this._audio = null;
            }
            this._lyrics = [];
        },

        // ----------------------------------------------------------
        // 留言
        // ----------------------------------------------------------

        openMessageDialog() {
            if (!this.current) return;
            var students = App.Plaza ? App.Plaza.students(true) : [];
            var options = students.filter(function (st) { return !st.archived; }).map(function (st) {
                return '<option value="' + esc(st.id) + '">' +
                    esc(App.Plaza.displayName(st)) + '（' + esc(st.realName || '') + '）</option>';
            }).join('');

            var overlay = document.createElement('div');
            overlay.className = 'bd-dialog-overlay';
            overlay.innerHTML = '' +
                '<div class="bd-dialog">' +
                    '<div class="bd-dialog-title">写生日祝福</div>' +
                    '<textarea class="bd-dialog-text" maxlength="' + MAX_MESSAGE + '" placeholder="最多 ' + MAX_MESSAGE + ' 字"></textarea>' +
                    '<label class="bd-dialog-check"><input type="checkbox" data-bd-anonymous> 匿名留言</label>' +
                    '<div class="bd-dialog-sign">' +
                        '<label>署名（从广场名单选择自己）' +
                            '<select data-bd-author>' + options + '</select></label>' +
                        '<label>广场密码<input type="password" data-bd-password autocomplete="current-password"></label>' +
                        '<label>显示<select data-bd-display><option value="nickname">昵称</option><option value="real">真实姓名</option></select></label>' +
                    '</div>' +
                    '<div class="bd-dialog-note" data-bd-note></div>' +
                    '<div class="bd-dialog-actions">' +
                        '<button type="button" data-bd-act="message-cancel">取消</button>' +
                        '<button type="button" class="primary" data-bd-act="message-submit">发布</button>' +
                    '</div>' +
                '</div>';

            document.body.appendChild(overlay);
            this._messageDialog = overlay;

            var anonymous = overlay.querySelector('[data-bd-anonymous]');
            var sign = overlay.querySelector('.bd-dialog-sign');
            var toggle = function () { sign.style.display = anonymous.checked ? 'none' : ''; };
            anonymous.addEventListener('change', toggle);
            toggle();

            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) {
                    this.closeMessageDialog();
                    return;
                }
                var actEl = e.target.closest('[data-bd-act]');
                if (!actEl) return;
                if (actEl.dataset.bdAct === 'message-submit') this.submitMessage();
                if (actEl.dataset.bdAct === 'message-cancel') this.closeMessageDialog();
            });
        },

        closeMessageDialog() {
            if (this._messageDialog) {
                this._messageDialog.remove();
                this._messageDialog = null;
            }
            this._messageBusy = false;
        },

        async submitMessage() {
            if (this._messageBusy || !this._messageDialog || !this.current) return;
            var dialog = this._messageDialog;
            var text = dialog.querySelector('.bd-dialog-text').value.trim();
            var anonymous = dialog.querySelector('[data-bd-anonymous]').checked;
            var note = dialog.querySelector('[data-bd-note]');

            if (!text) { note.textContent = '写点什么再发布'; return; }
            if (text.length > MAX_MESSAGE) { note.textContent = '最多 ' + MAX_MESSAGE + ' 字'; return; }

            var authorId = '';
            var authorName = '';
            var displayMode = 'anonymous';

            if (!anonymous) {
                var select = dialog.querySelector('[data-bd-author]');
                var password = dialog.querySelector('[data-bd-password]').value;
                var mode = dialog.querySelector('[data-bd-display]').value;
                authorId = select ? select.value : '';

                if (!authorId) { note.textContent = '请选择自己'; return; }
                if (!password.trim()) { note.textContent = '请输入广场密码'; return; }

                this._messageBusy = true;
                note.textContent = '正在验证…';
                var verify = await App.Plaza.verifyStudentPassword(authorId, password);
                this._messageBusy = false;

                if (!verify.ok) {
                    note.textContent = verify.reason === 'locked'
                        ? '输错次数太多，请等 30 秒再试'
                        : (verify.reason === 'nopwd' ? '这位同学还没有设置广场密码' : '广场密码不正确');
                    return;
                }

                var st = App.Plaza.getById(authorId);
                displayMode = mode === 'real' ? 'real' : 'nickname';
                authorName = displayMode === 'real'
                    ? (st.realName || App.Plaza.displayName(st))
                    : App.Plaza.displayName(st);
            }

            var result = this.addMessage(this.current.event.id, text, {
                anonymous: anonymous,
                authorId: authorId,
                authorName: authorName,
                displayMode: displayMode
            });

            if (!result.ok) {
                note.textContent = result.reason === 'limit' ? '留言数量已达到上限' : '发布失败，请重试';
                return;
            }

            this.closeMessageDialog();
            this.renderPage();
            this.toast('祝福已发布');
        },

        async adminDeleteMessage(id) {
            if (!id) return;
            var pwd = prompt('删除留言需要管理员密码：');
            if (pwd === null) return;
            var res = await App.Plaza.verifyAdminPassword(pwd);
            if (!res.ok) {
                this.toast('管理员密码不正确', true);
                return;
            }
            if (!confirm('删除这条留言？')) return;
            this.deleteMessage(id);
            this.renderPage();
            this.toast('留言已删除');
        },

        // ----------------------------------------------------------
        // 拍照
        // ----------------------------------------------------------

        openPhotoMode() {
            if (!this.current) return;
            var count = this.photosFor(this.current.event.id).length;
            if (count >= MAX_PHOTOS) {
                this.toast('这场生日已经保存 ' + MAX_PHOTOS + ' 张照片，请先在相册里删除一些', true);
                return;
            }

            var overlay = document.createElement('div');
            overlay.className = 'bd-photo-overlay';
            overlay.innerHTML = '' +
                '<div class="bd-photo-head">' +
                    '<span>拍合照</span>' +
                    '<button type="button" data-bd-act="close-photo">×</button>' +
                '</div>' +
                '<div class="bd-consent" data-bd-consent>' +
                    '<div class="bd-consent-card">' +
                        '<div class="bd-consent-title">拍照前请确认</div>' +
                        '<p>请注意，拍照前请确保征得所有出镜人员的同意。</p>' +
                        '<div class="bd-consent-actions">' +
                            '<button type="button" data-bd-act="consent-cancel">取消</button>' +
                            '<button type="button" class="primary" data-bd-act="consent">我已知晓，开始拍照</button>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
                '<div class="bd-photo-body" data-bd-photo-body hidden>' +
                    '<div class="bd-camera-stage" data-bd-camera-stage>' +
                        '<video data-bd-video autoplay playsinline muted></video>' +
                        '<canvas data-bd-canvas hidden></canvas>' +
                        '<div class="bd-sticker-layer" data-bd-stickers></div>' +
                    '</div>' +
                    '<div class="bd-photo-side">' +
                        '<div class="bd-sticker-panel">' +
                            '<div class="bd-sticker-title">贴纸 · 点一下加到照片，拖动可移动</div>' +
                            '<div class="bd-sticker-list">' +
                                STICKERS.map(function (s) {
                                    return '<button type="button" data-bd-act="sticker-add" data-sticker="' + s + '">' + s + '</button>';
                                }).join('') +
                            '</div>' +
                            '<div class="bd-sticker-tools">' +
                                '<button type="button" data-bd-act="sticker-smaller">−</button>' +
                                '<button type="button" data-bd-act="sticker-bigger">＋</button>' +
                                '<button type="button" data-bd-act="sticker-rotate">↻</button>' +
                                '<button type="button" data-bd-act="sticker-remove">删除</button>' +
                            '</div>' +
                        '</div>' +
                        '<label class="bd-dialog-check"><input type="checkbox" data-bd-public> 保存后公开到相册</label>' +
                        '<div class="bd-photo-actions">' +
                            '<button type="button" class="primary" data-bd-act="capture">拍摄</button>' +
                            '<button type="button" data-bd-act="photo-save" hidden>保存这张</button>' +
                            '<button type="button" data-bd-act="photo-retake" hidden>重拍</button>' +
                        '</div>' +
                        '<div class="bd-photo-note">保留摄像头原始分辨率，不做缩放；以无损 PNG 保存，文件会比较大。</div>' +
                    '</div>' +
                '</div>' +
                '<div class="bd-photo-status" data-bd-photo-status></div>';

            this.el.page.querySelector('.bd-shell')?.appendChild(overlay);
            this._photo = overlay;
        },

        async startCamera() {
            var overlay = this._photo;
            if (!overlay) return;
            overlay.querySelector('[data-bd-consent]').hidden = true;
            overlay.querySelector('[data-bd-photo-body]').hidden = false;

            try {
                this._photoStream = await navigator.mediaDevices.getUserMedia({
                    video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
                    audio: false
                });
                var video = overlay.querySelector('[data-bd-video]');
                video.srcObject = this._photoStream;
                await video.play().catch(function () { /* ignore */ });
                this.bindStickerDrag();
            } catch (e) {
                overlay.querySelector('[data-bd-photo-status]').textContent = '无法打开摄像头：' + (e.message || e);
            }
        },

        closePhotoMode() {
            if (this._photoStream) {
                this._photoStream.getTracks().forEach(function (track) { track.stop(); });
                this._photoStream = null;
            }
            if (this._photo) {
                this._photo.remove();
                this._photo = null;
            }
            this._stickers = [];
            this._selectedSticker = -1;
            this._captured = null;
        },

        bindStickerDrag() {
            var layer = this._photo?.querySelector('[data-bd-stickers]');
            if (!layer) return;
            var self = this;
            var drag = null;

            layer.addEventListener('pointerdown', function (e) {
                var el = e.target.closest('[data-sticker-index]');
                if (!el) return;
                var i = Number(el.dataset.stickerIndex);
                self._selectedSticker = i;
                var rect = layer.getBoundingClientRect();
                drag = {
                    index: i,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: self._stickers[i].x,
                    origY: self._stickers[i].y,
                    rect: rect
                };
                el.setPointerCapture?.(e.pointerId);
                e.preventDefault();
            });

            layer.addEventListener('pointermove', function (e) {
                if (!drag) return;
                var s = self._stickers[drag.index];
                if (!s) return;
                s.x = drag.origX + (e.clientX - drag.startX) / drag.rect.width;
                s.y = drag.origY + (e.clientY - drag.startY) / drag.rect.height;
                self.renderStickers();
            });

            layer.addEventListener('pointerup', function () { drag = null; });
            layer.addEventListener('pointercancel', function () { drag = null; });
        },

        addSticker(glyph) {
            if (!this._photo) return;
            this._stickers.push({ glyph: glyph, x: 0.5, y: 0.5, size: 0.16, rotation: 0 });
            this._selectedSticker = this._stickers.length - 1;
            this.renderStickers();
        },

        renderStickers() {
            var layer = this._photo?.querySelector('[data-bd-stickers]');
            if (!layer) return;

            layer.innerHTML = this._stickers.map(function (s, i) {
                return '<button type="button" class="bd-sticker' +
                    (i === this._selectedSticker ? ' selected' : '') +
                    '" data-sticker-index="' + i + '" style="left:' + (s.x * 100) +
                    '%;top:' + (s.y * 100) + '%;font-size:' + (s.size * 100) + 'cqh;' +
                    'transform:translate(-50%,-50%) rotate(' + s.rotation + 'deg);">' +
                    esc(s.glyph) + '</button>';
            }, this).join('');
        },

        resizeSticker(factor) {
            var s = this._stickers[this._selectedSticker];
            if (!s) return;
            s.size = Math.max(0.05, Math.min(0.55, s.size * factor));
            this.renderStickers();
        },

        rotateSticker() {
            var s = this._stickers[this._selectedSticker];
            if (!s) return;
            s.rotation = (s.rotation + 15) % 360;
            this.renderStickers();
        },

        removeSticker() {
            if (this._selectedSticker < 0) return;
            this._stickers.splice(this._selectedSticker, 1);
            this._selectedSticker = -1;
            this.renderStickers();
        },

        capturePhoto() {
            var overlay = this._photo;
            if (!overlay) return;
            var video = overlay.querySelector('[data-bd-video]');
            var canvas = overlay.querySelector('[data-bd-canvas]');
            if (!video || !canvas || !video.videoWidth) {
                this.toast('摄像头还没有准备好', true);
                return;
            }

            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            var ctx = canvas.getContext('2d');
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

            this._stickers.forEach(function (s) {
                ctx.save();
                ctx.translate(s.x * canvas.width, s.y * canvas.height);
                ctx.rotate(s.rotation * Math.PI / 180);
                ctx.font = (s.size * canvas.height) + 'px "Segoe UI Emoji","Apple Color Emoji",sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(s.glyph, 0, 0);
                ctx.restore();
            });

            this._captured = {
                dataUrl: canvas.toDataURL('image/png'),
                width: canvas.width,
                height: canvas.height
            };

            video.hidden = true;
            canvas.hidden = false;
            overlay.querySelector('[data-bd-act="capture"]').hidden = true;
            overlay.querySelector('[data-bd-act="photo-save"]').hidden = false;
            overlay.querySelector('[data-bd-act="photo-retake"]').hidden = false;
            overlay.querySelector('[data-bd-photo-status]').textContent = '照片已拍摄，确认后保存';
        },

        clearPhotoPreview() {
            var overlay = this._photo;
            if (!overlay) return;
            var video = overlay.querySelector('[data-bd-video]');
            var canvas = overlay.querySelector('[data-bd-canvas]');
            if (video) video.hidden = false;
            if (canvas) canvas.hidden = true;
            overlay.querySelector('[data-bd-act="capture"]').hidden = false;
            overlay.querySelector('[data-bd-act="photo-save"]').hidden = true;
            overlay.querySelector('[data-bd-act="photo-retake"]').hidden = true;
            overlay.querySelector('[data-bd-photo-status]').textContent = '';
            this._captured = null;
        },

        async savePhotoFromMode() {
            if (!this.current || !this._captured || !this._photo) return;
            var isPublic = !!this._photo.querySelector('[data-bd-public]').checked;
            var status = this._photo.querySelector('[data-bd-photo-status]');
            status.textContent = '正在保存…';

            try {
                await this.savePhoto(this.current.event, this._captured.dataUrl, {
                    public: isPublic,
                    width: this._captured.width,
                    height: this._captured.height
                });
                status.textContent = '照片已保存';
                this.closePhotoMode();
                this.renderPage();
                this.toast(isPublic ? '照片已保存并公开' : '照片已保存为私密');
            } catch (e) {
                status.textContent = '保存失败：' + (e.message || e);
            }
        },

        // ----------------------------------------------------------
        // 公开照片
        // ----------------------------------------------------------

        renderPhotos(photos) {
            var container = this.el.page.querySelector('.bd-photo-strip');
            if (!container) return;
            var self = this;

            photos.forEach(function (item) {
                var btn = container.querySelector('[data-bd-act="photo-view"][data-id="' + item.id + '"]');
                if (!btn) return;
                self.loadPhoto(item).then(function (data) {
                    if (!data || !data.dataUrl) return;
                    btn.style.backgroundImage = 'url("' + data.dataUrl + '")';
                    btn.classList.add('has-photo');
                }).catch(function () { /* ignore */ });
            });
        },

        async viewPhoto(id) {
            var item = this.photosData().items.find(function (p) { return p.id === id; });
            if (!item) return;
            try {
                var data = await this.loadPhoto(item);
                if (!data || !data.dataUrl) return;
                var overlay = document.createElement('div');
                overlay.className = 'bd-photo-view';
                overlay.innerHTML = '<img src="' + esc(data.dataUrl) + '" alt="生日合照">' +
                    '<button type="button">×</button>';
                document.body.appendChild(overlay);
                overlay.addEventListener('click', function () { overlay.remove(); });
            } catch (e) {
                this.toast('照片读取失败', true);
            }
        },

        toast(text, error) {
            var el = document.createElement('div');
            el.className = 'bd-toast' + (error ? ' error' : '');
            el.textContent = text;
            document.body.appendChild(el);
            setTimeout(function () { el.remove(); }, 2200);
        }
    };
})();
