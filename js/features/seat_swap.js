// ============================================================
// js/features/seat_swap.js
// 座位表 · 换座方案
//
//   - 规则方案：按组/排轮换，支持特殊组与冻结排；
//   - 手工映射：按姓名指定目标座位；
//   - 方案创建、编辑、复制、删除、导入、导出；
//   - 应用前预览，保留最近 3 份座位表备份；
//   - 所有关键操作写操作日志；不设管理员密码。
//
// 入口：座位表弹窗右上角「🔁 换座方案」。
// ============================================================

window.App = window.App || {};

(function () {
    'use strict';

    var App = window.App;

    var MAX_BACKUPS = 3;
    var MAX_AUDIT = 2000;
    var AUDIT_PAGE = 200;
    var ACTION_LABELS = {
        'scheme.create': '创建方案',
        'scheme.update': '编辑方案',
        'scheme.delete': '删除方案',
        'scheme.duplicate': '复制方案',
        'scheme.import': '导入方案',
        'scheme.export': '导出方案',
        'seatmap.apply': '应用方案',
        'seatmap.restore': '恢复备份',
        'seatmap.importMap': '导入手工映射',
        'seatmap.exportMap': '导出手工映射',
        'audit.export': '导出日志'
    };

    function esc(value) {
        return String(value === undefined || value === null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function clone(value) {
        return JSON.parse(JSON.stringify(value));
    }

    function randId(prefix) {
        return (prefix || 'sw_') + Date.now().toString(36) + '_' +
            Math.random().toString(36).slice(2, 7);
    }

    function int(value, fallback) {
        var n = parseInt(value, 10);
        return Number.isFinite(n) ? n : fallback;
    }

    function formatTime(ts) {
        var d = new Date(Number(ts) || Date.now());
        var pad = function (n) { return String(n).padStart(2, '0'); };
        return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
            pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    }

    function rowList(value) {
        return String(value === undefined || value === null ? '' : value)
            .split(/[,，、\s]+/)
            .map(function (v) { return parseInt(v, 10); })
            .filter(function (v) { return Number.isFinite(v); });
    }

    App.SeatSwap = {
        MAX_BACKUPS: MAX_BACKUPS,
        MAX_AUDIT: MAX_AUDIT,

        el: {},
        _inited: false,
        _opened: false,
        _view: 'schemes',
        _schemes: [],
        _history: [],
        _audit: [],
        _auditSearch: '',
        _auditAction: '',
        _auditLimit: AUDIT_PAGE,
        _editingId: '',
        _mapEdit: null,
        _preview: null,
        _pendingImport: null,
        _toastTimer: null,
        _labelsSynced: false,

        // ----------------------------------------------------------
        // 初始化 / 打开
        // ----------------------------------------------------------

        init() {
            this.el.modal = document.getElementById('seatingModal');
            this.el.layer = document.getElementById('seatSwapLayer');
            this.el.open = document.getElementById('seatSwapOpen');
            if (!this.el.modal || !this.el.layer) return;

            this._inited = true;
            this.bind();
            this.syncSeatLabels();
        },

        bind() {
            var self = this;

            this.el.open?.addEventListener('click', function () { self.open(); });

            this.el.layer.addEventListener('click', function (e) {
                var actionEl = e.target.closest('[data-act]');
                if (!actionEl) return;
                self.handleAction(actionEl.dataset.act, actionEl);
            });

            this.el.layer.addEventListener('input', function (e) {
                if (e.target.id === 'seatSwapAuditSearch') {
                    self._auditSearch = e.target.value || '';
                    self.applyAuditFilter();
                }
            });

            this.el.layer.addEventListener('change', function (e) {
                if (e.target.id === 'seatSwapAuditAction') {
                    self._auditAction = e.target.value || '';
                    self.applyAuditFilter();
                }

                if (e.target.id === 'seatSwapImportFile') {
                    var file = e.target.files && e.target.files[0];
                    e.target.value = '';
                    if (file) self.handleImportFile(file);
                }
            });

            document.addEventListener('keydown', function (e) {
                if (!self._opened) return;
                if (e.key === 'Escape') {
                    e.preventDefault();
                    self.close();
                }
            });

            if (typeof MutationObserver === 'function') {
                new MutationObserver(function () {
                    if (!self.el.modal.classList.contains('active') && self._opened) {
                        self.close(true);
                    }
                }).observe(this.el.modal, { attributes: true, attributeFilter: ['class'] });
            }
        },

        async open() {
            if (!this._inited) return;

            this.loadAll();
            this.ensureDefaultScheme();
            this.syncSeatLabels();

            this.el.layer.hidden = false;
            this._opened = true;
            this.renderShell();
            this.showSchemes();
        },

        close(silent) {
            if (!this._opened) return;
            if (this._animating) return;
            this._opened = false;
            this._pendingImport = null;
            this._preview = null;
            this._mapEdit = null;
            this.el.layer.hidden = true;
            if (!silent) this.toast('已关闭换座方案');
        },

        renderShell() {
            this.el.layer.innerHTML = '' +
                '<div class="seat-swap-head">' +
                    '<div class="seat-swap-title">' +
                        '<h3>换座方案</h3>' +
                        '<p>规则轮换或手工映射 · 应用前预览 · 不需要管理员密码 · 所有操作会记录</p>' +
                    '</div>' +
                    '<button type="button" class="seat-swap-close" data-act="close" title="关闭">&times;</button>' +
                '</div>' +
                '<div class="seat-swap-tabs">' +
                    '<button type="button" class="seat-swap-tab" data-act="tab" data-tab="schemes">方案</button>' +
                    '<button type="button" class="seat-swap-tab" data-act="tab" data-tab="audit">操作记录</button>' +
                    '<span class="seat-swap-tabs-spacer"></span>' +
                    '<button type="button" class="seat-swap-btn" data-act="import">导入方案</button>' +
                    '<button type="button" class="seat-swap-btn" data-act="export-all">导出全部</button>' +
                '</div>' +
                '<div class="seat-swap-content" id="seatSwapContent"></div>' +
                '<input type="file" id="seatSwapImportFile" accept=".json,.csv,.txt,application/json,text/csv" hidden>' +
                '<div class="seat-swap-toast" id="seatSwapToast"></div>';
        },

        renderTabs() {
            this.el.layer.querySelectorAll('.seat-swap-tab').forEach(function (tab) {
                tab.classList.toggle('active', tab.dataset.tab === (this._view === 'audit' ? 'audit' : 'schemes'));
            }.bind(this));
        },

        content() {
            return document.getElementById('seatSwapContent');
        },

        toast(text, error) {
            var el = document.getElementById('seatSwapToast');
            if (!el) {
                el = document.createElement('div');
                el.id = 'seatSwapToast';
                el.className = 'seat-swap-toast';
                this.el.layer.appendChild(el);
            }

            el.textContent = text || '';
            el.className = 'seat-swap-toast show' + (error ? ' error' : '');
            clearTimeout(this._toastTimer);
            this._toastTimer = setTimeout(function () {
                el.className = 'seat-swap-toast';
            }, 2200);
        },

        // ----------------------------------------------------------
        // 数据
        // ----------------------------------------------------------

        loadAll() {
            var schemes = App.Store ? App.Store.get('seatmapSchemes') : null;
            var history = App.Store ? App.Store.get('seatmapHistory') : null;
            var audit = App.Store ? App.Store.get('seatmapAudit') : null;

            this._schemes = schemes && Array.isArray(schemes.schemes)
                ? schemes.schemes.filter(function (s) { return s && s.id && (s.type === 'rule' || s.type === 'mapping'); })
                : [];
            this._history = history && Array.isArray(history.items) ? history.items.slice(0, MAX_BACKUPS) : [];
            this._audit = audit && Array.isArray(audit.items) ? audit.items.slice(0, MAX_AUDIT) : [];
        },

        saveSchemes() {
            if (App.Store && App.Store.set) {
                App.Store.set('seatmapSchemes', { version: 1, schemes: this._schemes });
            }
        },

        saveHistory() {
            if (App.Store && App.Store.set) {
                App.Store.set('seatmapHistory', { version: 1, items: this._history.slice(0, MAX_BACKUPS) });
            }
        },

        saveAudit() {
            if (App.Store && App.Store.set) {
                App.Store.set('seatmapAudit', { version: 1, items: this._audit.slice(0, MAX_AUDIT) });
            }
        },

        operator() {
            var plaza = App.Plaza;
            var me = plaza && plaza.me ? plaza.me() : null;
            if (me) {
                var name = '';
                try {
                    name = (plaza.displayName && plaza.displayName(me)) || me.nickname || me.realName || '同学';
                } catch (e) {
                    name = me.nickname || me.realName || '同学';
                }
                return { studentId: me.id || null, name: name, source: 'plaza' };
            }
            return { studentId: null, name: '未登录', source: 'anonymous' };
        },

        pushAudit(action, summary, extra) {
            var entry = {
                id: randId('log_'),
                ts: Date.now(),
                operator: this.operator(),
                action: action,
                summary: summary || '',
                details: extra && extra.details ? extra.details : {}
            };

            if (extra) {
                ['schemeId', 'schemeName', 'backupId'].forEach(function (key) {
                    if (extra[key]) entry[key] = extra[key];
                });
            }

            this._audit.unshift(entry);
            if (this._audit.length > MAX_AUDIT) this._audit.length = MAX_AUDIT;
            this.saveAudit();
            return entry;
        },

        seatmapData() {
            return App.ModalSeating && App.ModalSeating.data ? App.ModalSeating.data : null;
        },

        canApply() {
            if (!App.Store) return false;
            if (App.Store.canWrite && !App.Store.canWrite('seatmap')) return false;
            return true;
        },

        pushBackup(reason, schemeId) {
            var data = this.seatmapData();
            if (!data) return '';

            var item = {
                id: randId('bk_'),
                ts: Date.now(),
                operator: this.operator(),
                reason: reason || '换座前备份',
                schemeId: schemeId || '',
                cols: int(data.cols, 19),
                rows: clone(data.rows || [])
            };

            this._history.unshift(item);
            this._history = this._history.slice(0, MAX_BACKUPS);
            this.saveHistory();
            return item.id;
        },

        // ----------------------------------------------------------
        // 座位表布局
        // ----------------------------------------------------------

        getLayout(data) {
            var source = data || this.seatmapData();
            if (!source || !Array.isArray(source.rows) || !source.rows.length) {
                throw new Error('当前座位表为空，无法计算换座方案');
            }

            var rows = source.rows;
            var cols = int(source.cols, rows[0] ? rows[0].length : 0);
            if (!cols) throw new Error('座位表列数无效');

            var podiumIndex = -1;
            rows.forEach(function (row, idx) {
                if (Array.isArray(row) && row.some(function (cell) { return cell && cell.t === 'p'; })) {
                    if (podiumIndex >= 0) throw new Error('座位表里有多个讲台块，无法确定前后方向');
                    podiumIndex = idx;
                }
            });

            var studentIndices = rows.map(function (_, idx) { return idx; })
                .filter(function (idx) { return idx !== podiumIndex; });

            if (!studentIndices.length) throw new Error('座位表里没有学生排');

            var physicalIndices;
            if (podiumIndex === rows.length - 1) {
                // 讲台在最后一行（当前数据）：离讲台最近的是倒数第一个学生行
                physicalIndices = studentIndices.slice().reverse();
            } else if (podiumIndex === 0 || podiumIndex === -1) {
                physicalIndices = studentIndices.slice();
            } else {
                throw new Error('讲台行必须在座位表最顶部或最底部');
            }

            var starts = [];
            physicalIndices.forEach(function (dataIndex) {
                (rows[dataIndex] || []).forEach(function (cell, col) {
                    if (cell && cell.t === 'n' && starts.indexOf(col) === -1) starts.push(col);
                });
            });
            starts.sort(function (a, b) { return a - b; });

            var groups = [];
            var current = [];
            starts.forEach(function (col) {
                if (!current.length) {
                    current = [col];
                    return;
                }
                if (col - current[current.length - 1] <= 2) {
                    current.push(col);
                } else {
                    groups.push(current);
                    current = [col];
                }
            });
            if (current.length) groups.push(current);

            groups.forEach(function (group) {
                if (group.length !== 2) {
                    throw new Error('座位表横向分组不完整：每组需要左右两张桌');
                }
            });

            if (!groups.length) throw new Error('没有识别到横向座位组');

            var physicalRows = physicalIndices.map(function (dataIndex, i) {
                return { phys: i + 1, dataIndex: dataIndex, row: rows[dataIndex] };
            });

            var layout = {
                data: source,
                rows: rows,
                cols: cols,
                podiumIndex: podiumIndex,
                physicalRows: physicalRows,
                groups: groups.map(function (startsPair, i) {
                    return { index: i + 1, left: startsPair[0], right: startsPair[1] };
                }),
                seats: [],
                bySlot: {},
                byName: {},
                podium: null
            };

            // 讲台块在数据里的位置：预览要跟原座位表一样显示成一个块，而不是横条
            if (podiumIndex >= 0) {
                var podiumRow = rows[podiumIndex] || [];
                var podiumCol = -1;
                podiumRow.forEach(function (cell, col) {
                    if (podiumCol < 0 && cell && cell.t === 'p') podiumCol = col;
                });

                if (podiumCol >= 0) {
                    layout.groups.forEach(function (group) {
                        if (podiumCol === group.left) layout.podium = { group: group.index, side: 'left', col: podiumCol };
                        else if (podiumCol === group.right) layout.podium = { group: group.index, side: 'right', col: podiumCol };
                    });
                }
            }

            // 预览的排列顺序直接跟展示页的数据行顺序一致：
            // 讲台在最后一行时，预览里也从第8排往下排到第1排，讲台在底部。
            layout.displayRows = rows.map(function (_, dataIndex) {
                if (dataIndex === podiumIndex) return { kind: 'podium', dataIndex: dataIndex };
                var pr = physicalRows.find(function (item) { return item.dataIndex === dataIndex; });
                return pr ? { kind: 'row', phys: pr.phys, dataIndex: dataIndex } : null;
            }).filter(Boolean);

            physicalRows.forEach(function (pr) {
                layout.groups.forEach(function (group) {
                    ['left', 'right'].forEach(function (side) {
                        var col = group[side];
                        var cell = pr.row[col];
                        if (!cell || cell.t !== 'n') return;
                        var name = String(cell.n || '').trim();
                        if (!name) return;

                        var seat = {
                            name: name,
                            row: pr.phys,
                            group: group.index,
                            side: side,
                            col: col
                        };
                        layout.seats.push(seat);
                        layout.bySlot[seatKey(seat.row, seat.group, seat.side)] = seat;
                        if (layout.byName[name]) {
                            layout.byName[name].duplicate = true;
                            seat.duplicate = true;
                        } else {
                            layout.byName[name] = seat;
                        }
                    });
                });
            });

            return layout;
        },

        buildRows(assignments, layout) {
            var rows = layout.rows.map(function (row, idx) {
                if (idx === layout.podiumIndex) return clone(row);
                return new Array(layout.cols).fill(null);
            });

            assignments.forEach(function (assignment) {
                var target = assignment.target;
                if (!target || target.row < 1 || target.row > layout.physicalRows.length ||
                    target.group < 1 || target.group > layout.groups.length ||
                    (target.side !== 'left' && target.side !== 'right')) {
                    throw new Error('“' + assignment.name + '”的目标座位无效');
                }

                var group = layout.groups[target.group - 1];
                var col = group[target.side];
                var dataIndex = layout.physicalRows[target.row - 1].dataIndex;
                var row = rows[dataIndex];

                if (row[col] != null) {
                    throw new Error('目标座位冲突：第 ' + target.row + ' 排 ' + target.group +
                        ' 组 ' + (target.side === 'left' ? '左' : '右') + ' 已被占用');
                }

                row[col] = { t: 'n', n: assignment.name };
                row[col + 1] = { t: 's' };
            });

            return { version: 2, cols: layout.cols, rows: rows };
        },

        shiftGroup(group, groupCount, wallSide) {
            if (wallSide === 'right') {
                return group === groupCount ? 1 : group + 1;
            }
            return group === 1 ? groupCount : group - 1;
        },

        validateRuleScheme(scheme, layout) {
            var errors = [];
            var rules = scheme.rules || {};

            var groupCount = int(rules.groupCount, layout.groups.length);
            if (groupCount !== layout.groups.length) {
                errors.push('方案要求 ' + groupCount + ' 组，当前座位表识别到 ' +
                    layout.groups.length + ' 组');
            }

            var frontRows = int(rules.frontRows, 4);
            var backRows = int(rules.backRows, 3);
            var frozenRows = Array.isArray(rules.frozenRows) ? rules.frozenRows.map(Number) : [];

            if (frontRows < 1 || backRows < 1) errors.push('前四排和后三排的数量必须大于 0');

            if (frontRows + backRows + frozenRows.length !== layout.physicalRows.length) {
                errors.push('前' + frontRows + '排 + 后' + backRows + '排 + 冻结' +
                    frozenRows.length + '排，与当前 ' + layout.physicalRows.length + ' 个学生排不一致');
            }

            frozenRows.forEach(function (row) {
                if (!Number.isFinite(row) || row < 1 || row > layout.physicalRows.length) {
                    errors.push('冻结排 ' + row + ' 超出范围');
                }
            });

            var special = rules.special || {};
            var names = Array.isArray(special.names) ? special.names.map(String).map(function (s) {
                return s.trim();
            }).filter(Boolean) : [];
            var fixedRow = int(special.fixedRow, 5);
            var swapRows = Array.isArray(special.swapRows) ? special.swapRows.map(Number) : [];

            if (names.length !== 2) errors.push('特殊组需要指定恰好两名学生');
            if (names.length === 2 && names[0] === names[1]) errors.push('特殊组的两名学生不能是同一个人');

            var specialSeats = [];
            names.forEach(function (name) {
                var found = layout.seats.filter(function (seat) { return seat.name === name; });
                if (found.length !== 1) {
                    errors.push(found.length === 0 ? '当前座位表找不到“' + name + '”' :
                        '当前座位表里有多个“' + name + '”');
                } else {
                    specialSeats.push(found[0]);
                }
            });

            if (specialSeats.length === 2) {
                if (specialSeats[0].row !== fixedRow || specialSeats[1].row !== fixedRow) {
                    errors.push('“' + names.join('、') + '”必须都在第 ' + fixedRow + ' 排');
                }
                if (specialSeats[0].group !== specialSeats[1].group) {
                    errors.push('“' + names.join('、') + '”必须在同一组');
                }
            }

            var backStart = frontRows + 1;
            var backEnd = frontRows + backRows;
            if (fixedRow < backStart || fixedRow > backEnd) {
                errors.push('特殊固定排 ' + fixedRow + ' 不在后' + backRows + '排（第' +
                    backStart + '–' + backEnd + '排）范围内');
            }

            if (swapRows.length !== 2) errors.push('特殊组需要指定两排进行互换');
            if (swapRows[0] === swapRows[1]) errors.push('特殊组互换的两排不能是同一排');
            swapRows.forEach(function (row) {
                if (row < backStart || row > backEnd) errors.push('交换排 ' + row + ' 不在后三排范围内');
            });

            var wallSide = rules.wallSide === 'right' ? 'right' : 'left';
            if (rules.wallSide !== 'left' && rules.wallSide !== 'right') {
                errors.push('靠墙侧必须是 left 或 right');
            }

            return {
                errors: errors,
                rules: {
                    groupCount: groupCount,
                    frontRows: frontRows,
                    backRows: backRows,
                    backStart: backStart,
                    backEnd: backEnd,
                    frozenRows: frozenRows,
                    fixedRow: fixedRow,
                    swapRows: swapRows,
                    specialNames: names,
                    wallSide: wallSide
                },
                specialGroup: specialSeats.length === 2 && specialSeats[0].group === specialSeats[1].group
                    ? specialSeats[0].group : 0
            };
        },

        computeRuleScheme(scheme, layout) {
            var validation = this.validateRuleScheme(scheme, layout);
            if (validation.errors.length) throw new Error(validation.errors.join('\n'));

            var r = validation.rules;
            var frozen = new Set(r.frozenRows);
            var assignments = [];

            layout.seats.forEach(function (seat) {
                if (seat.duplicate) throw new Error('座位表里有重名学生：' + seat.name);

                var target = { row: seat.row, group: seat.group, side: seat.side };

                if (!frozen.has(seat.row)) {
                    target.group = this.shiftGroup(seat.group, r.groupCount, r.wallSide);

                    if (seat.row <= r.frontRows) {
                        target.row = seat.row === r.frontRows ? 1 : seat.row + 1;
                    } else if (seat.row >= r.backStart && seat.row <= r.backEnd) {
                        if (seat.group === validation.specialGroup) {
                            if (seat.row === r.fixedRow) {
                                target.row = seat.row;
                            } else if (seat.row === r.swapRows[0]) {
                                target.row = r.swapRows[1];
                            } else if (seat.row === r.swapRows[1]) {
                                target.row = r.swapRows[0];
                            } else {
                                target.row = seat.row;
                            }
                        } else {
                            target.row = seat.row === r.backEnd ? r.backStart : seat.row + 1;
                        }
                    }
                }

                assignments.push({
                    name: seat.name,
                    source: { row: seat.row, group: seat.group, side: seat.side },
                    target: target
                });
            }, this);

            this.assertUniqueTargets(assignments);
            return assignments;
        },

        computeMappingScheme(scheme, layout) {
            if (!Array.isArray(scheme.assignments)) throw new Error('手工映射方案缺少 assignments');

            layout.seats.forEach(function (seat) {
                if (seat.duplicate) throw new Error('座位表里有重名学生：' + seat.name);
            });

            var currentNames = new Set(layout.seats.map(function (seat) { return seat.name; }));
            var seen = new Set();
            var targetKeys = new Set();
            var assignments = [];

            scheme.assignments.forEach(function (item) {
                var name = String(item && item.name || '').trim();
                var target = item && item.target;

                if (!name) throw new Error('手工映射里有空姓名');
                if (!currentNames.has(name)) throw new Error('当前座位表找不到“' + name + '”');
                if (seen.has(name)) throw new Error('“' + name + '”在映射里出现了多次');
                seen.add(name);

                if (!target || !Number.isFinite(Number(target.row)) || !Number.isFinite(Number(target.group)) ||
                    (target.side !== 'left' && target.side !== 'right')) {
                    throw new Error('“' + name + '”的目标座位无效');
                }

                var normalized = {
                    row: Number(target.row),
                    group: Number(target.group),
                    side: target.side
                };

                if (normalized.row < 1 || normalized.row > layout.physicalRows.length ||
                    normalized.group < 1 || normalized.group > layout.groups.length) {
                    throw new Error('“' + name + '”的目标排/组超出范围');
                }

                var key = seatKey(normalized.row, normalized.group, normalized.side);
                if (targetKeys.has(key)) throw new Error('多个学生被分配到同一个目标座位');
                targetKeys.add(key);

                var source = layout.byName[name];
                assignments.push({
                    name: name,
                    source: { row: source.row, group: source.group, side: source.side },
                    target: normalized
                });
            });

            var missing = layout.seats.filter(function (seat) {
                return !seen.has(seat.name);
            }).map(function (seat) { return seat.name; });

            if (missing.length) {
                throw new Error('还有学生没有目标座位：' + missing.slice(0, 12).join('、') +
                    (missing.length > 12 ? ' 等 ' + missing.length + ' 人' : ''));
            }

            return assignments;
        },

        assertUniqueTargets(assignments) {
            var used = new Set();
            assignments.forEach(function (assignment) {
                var key = seatKey(assignment.target.row, assignment.target.group, assignment.target.side);
                if (used.has(key)) {
                    throw new Error('换座结果有多个学生落到同一个座位，请检查方案');
                }
                used.add(key);
            });
        },

        slotMapFromLayout(layout) {
            var map = {};
            layout.seats.forEach(function (seat) {
                map[seatKey(seat.row, seat.group, seat.side)] = seat.name;
            });
            return map;
        },

        slotMapFromAssignments(assignments) {
            var map = {};
            assignments.forEach(function (a) {
                map[seatKey(a.target.row, a.target.group, a.target.side)] = a.name;
            });
            return map;
        },

        // ----------------------------------------------------------
        // 方案列表
        // ----------------------------------------------------------

        ensureDefaultScheme() {
            if (this._schemes.length) return;

            var layout;
            try { layout = this.getLayout(); } catch (e) { layout = null; }
            var names = ['雒淑媛', '周梦梵'];

            if (layout) {
                var row5 = layout.seats.filter(function (s) { return s.row === 5; });
                var currentNames = row5.map(function (s) { return s.name; });
                if (currentNames.indexOf('雒淑媛') >= 0 && currentNames.indexOf('周梦梵') >= 0) {
                    names = ['雒淑媛', '周梦梵'];
                }
            }

            var scheme = {
                version: 1,
                id: 'sw_default_1',
                name: '班长方案一',
                type: 'rule',
                description: '1组靠墙、4组靠窗；前四排和后三排轮换；特殊两人固定第5排，所在组第6、7排互换；第8排冻结。',
                createdAt: Date.now(),
                updatedAt: Date.now(),
                rules: {
                    groupCount: 4,
                    wallSide: 'left',
                    frozenRows: [8],
                    frontRows: 4,
                    backRows: 3,
                    special: {
                        names: names,
                        fixedRow: 5,
                        swapRows: [6, 7]
                    }
                }
            };

            this._schemes.push(scheme);
            this.saveSchemes();
            this.pushAudit('scheme.create', '初始化默认方案「' + scheme.name + '」', {
                schemeId: scheme.id,
                schemeName: scheme.name
            });
        },

        showSchemes() {
            this._view = 'schemes';
            this._pendingImport = null;
            this.renderTabs();

            var content = this.content();
            if (!content) return;

            var layout = null;
            var layoutError = '';
            try { layout = this.getLayout(); } catch (e) { layoutError = e.message; }

            var html = '';

            if (!App.Store || !App.Store.available) {
                html += '<div class="seat-swap-offline">本地服务未连接：方案、备份和日志暂时只留在当前页面，刷新后可能丢失。</div>';
            }

            if (layoutError) {
                html += '<div class="seat-swap-error">' + esc(layoutError) + '</div>';
            }

            html += '' +
                '<div class="seat-swap-toolbar">' +
                    '<button type="button" class="seat-swap-btn primary" data-act="create-rule">＋ 规则方案</button>' +
                    '<button type="button" class="seat-swap-btn" data-act="create-map">＋ 手工映射</button>' +
                    '<button type="button" class="seat-swap-btn" data-act="import">导入</button>' +
                    '<button type="button" class="seat-swap-btn" data-act="export-all">导出全部</button>' +
                    '<span class="seat-swap-grow"></span>' +
                    '<span class="seat-swap-section-hint">' +
                        (layout ? '当前：' + layout.physicalRows.length + ' 个学生排 · ' +
                            layout.groups.length + ' 组 · ' + layout.seats.length + ' 人' : '当前座位表无法计算') +
                    '</span>' +
                '</div>';

            if (this._history.length) {
                html += '<div class="seat-swap-section">' +
                    '<div class="seat-swap-section-head">' +
                        '<span class="seat-swap-section-title">最近备份</span>' +
                        '<span class="seat-swap-section-hint">保留最近 ' + MAX_BACKUPS + ' 份</span>' +
                    '</div>' +
                    '<div class="seat-swap-backup-list">';

                this._history.slice(0, MAX_BACKUPS).forEach(function (item) {
                    html += '<div class="seat-swap-backup">' +
                        '<span class="seat-swap-backup-main"><time>' + esc(formatTime(item.ts)) + '</time> · ' +
                            esc(item.reason || '换座前备份') +
                            (item.operator && item.operator.name ? ' · ' + esc(item.operator.name) : '') +
                        '</span>' +
                        '<button type="button" class="seat-swap-btn" data-act="restore" data-id="' +
                            esc(item.id) + '">恢复</button>' +
                    '</div>';
                });

                html += '</div></div>';
            }

            html += '<div class="seat-swap-section">' +
                '<div class="seat-swap-section-head">' +
                    '<span class="seat-swap-section-title">换座方案</span>' +
                    '<span class="seat-swap-section-hint">共 ' + this._schemes.length + ' 个</span>' +
                '</div>';

            if (!this._schemes.length) {
                html += '<div class="seat-swap-empty">还没有方案，点上方「＋ 规则方案」或「＋ 手工映射」创建。</div>';
            } else {
                html += '<div class="seat-swap-scheme-grid">';
                this._schemes.forEach(function (scheme) {
                    html += this.schemeCardHtml(scheme, layout);
                }, this);
                html += '</div>';
            }

            html += '</div>';

            content.innerHTML = html;
        },

        schemeCardHtml(scheme, layout) {
            var type = scheme.type === 'mapping' ? '手工映射' : '规则方案';
            var typeClass = scheme.type === 'mapping' ? ' mapping' : '';
            var summary = '';

            if (scheme.type === 'mapping') {
                summary = '手工指定目标座位 · ' +
                    (Array.isArray(scheme.assignments) ? scheme.assignments.length : 0) + ' 条映射';
            } else {
                var r = scheme.rules || {};
                var special = r.special || {};
                summary = '前' + int(r.frontRows, 4) + '排 / 后' + int(r.backRows, 3) +
                    '排轮换 · 冻结第' + ((r.frozenRows || []).join('、') || '—') + '排' +
                    (special.names && special.names.length
                        ? ' · 特殊：' + special.names.join('、') + '固定第' + int(special.fixedRow, 5) + '排'
                        : '');
            }

            return '<div class="seat-swap-card">' +
                '<div class="seat-swap-card-head">' +
                    '<span class="seat-swap-card-name" title="' + esc(scheme.name) + '">' + esc(scheme.name) + '</span>' +
                    '<span class="seat-swap-tag' + typeClass + '">' + type + '</span>' +
                '</div>' +
                '<div class="seat-swap-card-desc">' + esc(scheme.description || summary) + '</div>' +
                '<div class="seat-swap-card-meta">更新于 ' + esc(formatTime(scheme.updatedAt || scheme.createdAt)) + '</div>' +
                '<div class="seat-swap-card-actions">' +
                    '<button type="button" class="seat-swap-btn primary" data-act="preview" data-id="' + esc(scheme.id) + '">预览 / 应用</button>' +
                    '<button type="button" class="seat-swap-btn" data-act="edit" data-id="' + esc(scheme.id) + '">编辑</button>' +
                    '<button type="button" class="seat-swap-btn" data-act="duplicate" data-id="' + esc(scheme.id) + '">复制</button>' +
                    '<button type="button" class="seat-swap-btn" data-act="export" data-id="' + esc(scheme.id) + '">导出</button>' +
                    '<button type="button" class="seat-swap-btn" data-act="export-csv" data-id="' + esc(scheme.id) + '">CSV</button>' +
                    '<button type="button" class="seat-swap-btn danger" data-act="delete" data-id="' + esc(scheme.id) + '">删除</button>' +
                '</div>' +
            '</div>';
        },

        // ----------------------------------------------------------
        // 规则方案编辑器
        // ----------------------------------------------------------

        showRuleEditor(id) {
            var layout;
            try {
                layout = this.getLayout();
            } catch (e) {
                this.toast(e.message, true);
                this.showSchemes();
                return;
            }

            this._view = 'schemes';
            this._editingId = id || '';
            this.renderTabs();

            var scheme = id ? this._schemes.find(function (s) { return s.id === id; }) : null;
            var rules = scheme && scheme.rules ? scheme.rules : null;
            var special = rules && rules.special ? rules.special : null;
            var allNames = [];
            layout.seats.forEach(function (seat) {
                if (allNames.indexOf(seat.name) === -1) allNames.push(seat.name);
            });

            var name1 = special && special.names ? special.names[0] || '' : '雒淑媛';
            var name2 = special && special.names ? special.names[1] || '' : '周梦梵';
            if (allNames.indexOf(name1) === -1) allNames.push(name1);
            if (allNames.indexOf(name2) === -1) allNames.push(name2);

            var options = function (selected) {
                return allNames.map(function (name) {
                    return '<option value="' + esc(name) + '"' + (name === selected ? ' selected' : '') + '>' +
                        esc(name) + '</option>';
                }).join('');
            };

            var content = this.content();
            content.innerHTML = '' +
                '<div class="seat-swap-toolbar">' +
                    '<button type="button" class="seat-swap-btn" data-act="back">← 返回方案列表</button>' +
                    '<span class="seat-swap-section-hint">' + (scheme ? '编辑规则方案' : '新建规则方案') + '</span>' +
                '</div>' +
                '<div class="seat-swap-form">' +
                    '<div class="seat-swap-form-grid two">' +
                        '<label class="seat-swap-field"><span>方案名称</span>' +
                            '<input class="seat-swap-input" id="seatSwapName" maxlength="30" value="' +
                                esc(scheme ? scheme.name : '新换座方案') + '"></label>' +
                        '<label class="seat-swap-field"><span>说明</span>' +
                            '<input class="seat-swap-input" id="seatSwapDesc" maxlength="200" value="' +
                                esc(scheme ? scheme.description || '' : '') + '"></label>' +
                    '</div>' +
                    '<div class="seat-swap-form-grid">' +
                        '<label class="seat-swap-field"><span>横向组数</span>' +
                            '<input type="number" class="seat-swap-input" id="seatSwapGroupCount" min="1" max="12" value="' +
                                int(rules && rules.groupCount, layout.groups.length) + '"></label>' +
                        '<label class="seat-swap-field"><span>靠墙侧</span>' +
                            '<select class="seat-swap-select" id="seatSwapWallSide">' +
                                '<option value="left"' + (!rules || rules.wallSide !== 'right' ? ' selected' : '') + '>左侧（1组）</option>' +
                                '<option value="right"' + (rules && rules.wallSide === 'right' ? ' selected' : '') + '>右侧（末组）</option>' +
                            '</select></label>' +
                        '<label class="seat-swap-field"><span>冻结排</span>' +
                            '<input class="seat-swap-input" id="seatSwapFrozenRows" placeholder="8" value="' +
                                esc(rules && rules.frozenRows ? rules.frozenRows.join(',') : '8') + '"></label>' +
                    '</div>' +
                    '<div class="seat-swap-form-grid">' +
                        '<label class="seat-swap-field"><span>前几排轮换</span>' +
                            '<input type="number" class="seat-swap-input" id="seatSwapFrontRows" min="1" max="20" value="' +
                                int(rules && rules.frontRows, 4) + '"></label>' +
                        '<label class="seat-swap-field"><span>后几排轮换</span>' +
                            '<input type="number" class="seat-swap-input" id="seatSwapBackRows" min="1" max="20" value="' +
                                int(rules && rules.backRows, 3) + '"></label>' +
                        '<label class="seat-swap-field"><span>特殊固定排</span>' +
                            '<input type="number" class="seat-swap-input" id="seatSwapFixedRow" min="1" max="20" value="' +
                                int(special && special.fixedRow, 5) + '"></label>' +
                    '</div>' +
                    '<div class="seat-swap-form-grid three">' +
                        '<label class="seat-swap-field"><span>特殊学生 1</span>' +
                            '<select class="seat-swap-select" id="seatSwapSpecial1">' + options(name1) + '</select></label>' +
                        '<label class="seat-swap-field"><span>特殊学生 2</span>' +
                            '<select class="seat-swap-select" id="seatSwapSpecial2">' + options(name2) + '</select></label>' +
                        '<label class="seat-swap-field"><span>该组互换的两排</span>' +
                            '<input class="seat-swap-input" id="seatSwapSwapRows" placeholder="6,7" value="' +
                                esc(special && special.swapRows ? special.swapRows.join(',') : '6,7') + '"></label>' +
                    '</div>' +
                    '<div class="seat-swap-form-note">' +
                        '规则：靠墙组移到靠窗位置，其余组向墙移动；前几排轮换为“末排→首排、其余后退一排”；' +
                        '后几排按规则轮换，特殊组固定排不动、指定两排互换；冻结排完全不动。' +
                    '</div>' +
                    '<div class="seat-swap-error" id="seatSwapFormError" style="display:none"></div>' +
                    '<div class="seat-swap-form-actions">' +
                        '<button type="button" class="seat-swap-btn primary" data-act="rule-preview">预览结果</button>' +
                        '<button type="button" class="seat-swap-btn" data-act="rule-save">保存方案</button>' +
                        '<button type="button" class="seat-swap-btn" data-act="back">取消</button>' +
                    '</div>' +
                '</div>';
        },

        readRuleForm() {
            var existing = this._editingId
                ? this._schemes.find(function (s) { return s.id === this._editingId; }.bind(this))
                : null;

            var scheme = {
                version: 1,
                id: existing ? existing.id : randId('sw_rule_'),
                name: String(document.getElementById('seatSwapName')?.value || '').trim() || '换座方案',
                type: 'rule',
                description: String(document.getElementById('seatSwapDesc')?.value || '').trim(),
                createdAt: existing ? existing.createdAt : Date.now(),
                updatedAt: Date.now(),
                rules: {
                    groupCount: int(document.getElementById('seatSwapGroupCount')?.value, 4),
                    wallSide: document.getElementById('seatSwapWallSide')?.value === 'right' ? 'right' : 'left',
                    frozenRows: rowList(document.getElementById('seatSwapFrozenRows')?.value),
                    frontRows: int(document.getElementById('seatSwapFrontRows')?.value, 4),
                    backRows: int(document.getElementById('seatSwapBackRows')?.value, 3),
                    special: {
                        names: [
                            String(document.getElementById('seatSwapSpecial1')?.value || '').trim(),
                            String(document.getElementById('seatSwapSpecial2')?.value || '').trim()
                        ],
                        fixedRow: int(document.getElementById('seatSwapFixedRow')?.value, 5),
                        swapRows: rowList(document.getElementById('seatSwapSwapRows')?.value)
                    }
                }
            };

            return scheme;
        },

        showFormError(text) {
            var el = document.getElementById('seatSwapFormError');
            if (!el) { this.toast(text, true); return; }
            el.style.display = text ? 'block' : 'none';
            el.textContent = text || '';
        },

        saveRuleFromForm() {
            var scheme = this.readRuleForm();
            var layout;
            try { layout = this.getLayout(); } catch (e) {
                this.showFormError(e.message);
                return;
            }

            var validation = this.validateRuleScheme(scheme, layout);
            if (validation.errors.length) {
                this.showFormError(validation.errors.join('\n'));
                return;
            }

            this.upsertScheme(scheme, this._editingId ? 'scheme.update' : 'scheme.create');
            this.toast('规则方案已保存');
            this.showSchemes();
        },

        previewRuleFromForm() {
            var scheme = this.readRuleForm();
            var layout;
            try { layout = this.getLayout(); } catch (e) {
                this.showFormError(e.message);
                return;
            }

            var assignments;
            try {
                assignments = this.computeRuleScheme(scheme, layout);
            } catch (e) {
                this.showFormError(e.message);
                return;
            }

            this.showFormError('');
            this._preview = {
                scheme: scheme,
                layout: layout,
                assignments: assignments,
                persistOnApply: true,
                title: scheme.name,
                description: scheme.description
            };
            this.showPreview();
        },

        // ----------------------------------------------------------
        // 手工映射编辑器
        // ----------------------------------------------------------

        showMapEditor(id, initialMapping, presetMeta) {
            var layout;
            try {
                layout = this.getLayout();
            } catch (e) {
                this.toast(e.message, true);
                this.showSchemes();
                return;
            }

            var scheme = id ? this._schemes.find(function (s) { return s.id === id; }) : null;
            var mapping = initialMapping ? clone(initialMapping) : null;

            if (!mapping && scheme && Array.isArray(scheme.assignments)) {
                mapping = {};
                scheme.assignments.forEach(function (item) {
                    if (layout.byName[item.name] && item.target) {
                        mapping[item.name] = {
                            row: Number(item.target.row),
                            group: Number(item.target.group),
                            side: item.target.side === 'right' ? 'right' : 'left'
                        };
                    }
                });
            }

            if (!mapping) mapping = this.identityMapping(layout);

            Object.keys(mapping).forEach(function (name) {
                if (!layout.byName[name]) delete mapping[name];
            });
            layout.seats.forEach(function (seat) {
                if (!mapping[seat.name]) {
                    mapping[seat.name] = { row: seat.row, group: seat.group, side: seat.side };
                }
            });

            this._mapEdit = {
                id: id || '',
                name: scheme ? scheme.name : (presetMeta && presetMeta.name) || '手工换座方案',
                description: scheme ? scheme.description || '' : (presetMeta && presetMeta.description) || '',
                mapping: mapping,
                selected: '',
                layout: layout
            };

            this._view = 'schemes';
            this.renderTabs();
            this.renderMapEditor();
        },

        identityMapping(layout) {
            var mapping = {};
            layout.seats.forEach(function (seat) {
                mapping[seat.name] = { row: seat.row, group: seat.group, side: seat.side };
            });
            return mapping;
        },

        renderMapEditor() {
            var state = this._mapEdit;
            if (!state) return;

            var layout = state.layout;
            var mapping = state.mapping;
            var content = this.content();

            var changed = 0;
            layout.seats.forEach(function (seat) {
                var target = mapping[seat.name];
                if (!target || target.row !== seat.row || target.group !== seat.group || target.side !== seat.side) {
                    changed += 1;
                }
            });

            content.innerHTML = '' +
                '<div class="seat-swap-toolbar">' +
                    '<button type="button" class="seat-swap-btn" data-act="back">← 返回方案列表</button>' +
                    '<span class="seat-swap-map-status">已移动 <b>' + changed + '</b> 人；点击左侧学生，再点右侧目标座位。</span>' +
                    '<span class="seat-swap-grow"></span>' +
                    '<button type="button" class="seat-swap-btn" data-act="map-reset">恢复当前座位</button>' +
                    '<button type="button" class="seat-swap-btn primary" data-act="map-preview">预览结果</button>' +
                    '<button type="button" class="seat-swap-btn" data-act="map-save">保存方案</button>' +
                '</div>' +
                '<div class="seat-swap-form-grid two" style="margin-bottom:10px">' +
                    '<label class="seat-swap-field"><span>方案名称</span>' +
                        '<input class="seat-swap-input" id="seatSwapMapName" maxlength="30" value="' + esc(state.name) + '"></label>' +
                    '<label class="seat-swap-field"><span>说明</span>' +
                        '<input class="seat-swap-input" id="seatSwapMapDesc" maxlength="200" value="' + esc(state.description) + '"></label>' +
                '</div>' +
                '<div class="seat-swap-map-cols">' +
                    '<div class="seat-swap-map-pane">' +
                        '<h5>当前座位 · 点一名学生</h5>' +
                        this.renderMapGrid(layout, mapping, 'current', state.selected) +
                    '</div>' +
                    '<div class="seat-swap-map-pane">' +
                        '<h5>目标座位 · 点一个位置</h5>' +
                        this.renderMapGrid(layout, mapping, 'target', state.selected) +
                    '</div>' +
                '</div>';
        },

        renderMapGrid(layout, mapping, mode, selected) {
            var occupiedTargets = {};
            Object.keys(mapping).forEach(function (name) {
                var t = mapping[name];
                occupiedTargets[seatKey(t.row, t.group, t.side)] = name;
            });

            var html = '<div class="seat-swap-map-grid">';
            html += '<div class="seat-swap-map-row"><span class="seat-swap-map-row-label"></span>';
            layout.groups.forEach(function (g) {
                html += '<span class="seat-swap-map-row-label">' + g.index + '组</span>';
            });
            html += '</div>';

            layout.physicalRows.forEach(function (pr) {
                html += '<div class="seat-swap-map-row">' +
                    '<span class="seat-swap-map-row-label">第' + pr.phys + '排</span>';

                layout.groups.forEach(function (group) {
                    html += '<div class="seat-swap-map-group">';

                    ['left', 'right'].forEach(function (side) {
                        var sourceSeat = layout.bySlot[seatKey(pr.phys, group.index, side)];
                        var key = seatKey(pr.phys, group.index, side);

                        if (mode === 'current') {
                            if (!sourceSeat) {
                                html += '<span class="seat-swap-seat empty"></span>';
                            } else {
                                html += '<button type="button" class="seat-swap-seat' +
                                    (selected === sourceSeat.name ? ' selected' : '') +
                                    '" data-act="select-student" data-name="' + esc(sourceSeat.name) +
                                    '" title="' + esc(sourceSeat.name) + '">' + esc(sourceSeat.name) + '</button>';
                            }
                            return;
                        }

                        var assigned = occupiedTargets[key] || '';
                        var changed = false;
                        if (assigned) {
                            var source = layout.byName[assigned];
                            var t = mapping[assigned];
                            changed = !source || t.row !== source.row || t.group !== source.group || t.side !== source.side;
                        }

                        var selectedTarget = selected && mapping[selected] &&
                            seatKey(mapping[selected].row, mapping[selected].group, mapping[selected].side) === key;

                        html += '<button type="button" class="seat-swap-seat' +
                            (changed ? ' changed' : '') +
                            (selectedTarget ? ' selected-target' : '') +
                            (assigned ? '' : ' empty') +
                            '" data-act="target-seat" data-row="' + pr.phys +
                            '" data-group="' + group.index + '" data-side="' + side + '"' +
                            ' title="' + esc(assigned || '空座位') + '">' +
                            (assigned ? esc(assigned) : '·') + '</button>';
                    });

                    html += '</div>';
                });

                html += '</div>';
            });

            html += '</div>';
            return html;
        },

        selectStudent(name) {
            if (!this._mapEdit) return;
            this._mapEdit.selected = this._mapEdit.selected === name ? '' : name;
            this.renderMapEditor();
        },

        assignTarget(row, group, side) {
            var state = this._mapEdit;
            if (!state) return;
            if (!state.selected) {
                this.toast('先点左侧一名学生，再点目标座位');
                return;
            }

            var selected = state.selected;
            var mapping = state.mapping;
            var oldTarget = mapping[selected];
            var newTarget = { row: row, group: group, side: side };
            var newKey = seatKey(row, group, side);
            var occupant = '';

            Object.keys(mapping).forEach(function (name) {
                if (name === selected) return;
                var t = mapping[name];
                if (seatKey(t.row, t.group, t.side) === newKey) occupant = name;
            });

            if (occupant) {
                mapping[occupant] = oldTarget;
            }
            mapping[selected] = newTarget;
            state.selected = '';
            this.renderMapEditor();
        },

        resetMap() {
            if (!this._mapEdit) return;
            this._mapEdit.mapping = this.identityMapping(this._mapEdit.layout);
            this._mapEdit.selected = '';
            this.renderMapEditor();
        },

        readMapMeta() {
            if (!this._mapEdit) return;
            this._mapEdit.name = String(document.getElementById('seatSwapMapName')?.value || '').trim() || '手工换座方案';
            this._mapEdit.description = String(document.getElementById('seatSwapMapDesc')?.value || '').trim();
        },

        mappingSchemeFromEditor() {
            var state = this._mapEdit;
            if (!state) return null;

            var assignments = [];
            var layout = state.layout;

            layout.seats.forEach(function (seat) {
                var target = state.mapping[seat.name] || {
                    row: seat.row, group: seat.group, side: seat.side
                };
                assignments.push({
                    name: seat.name,
                    target: {
                        row: Number(target.row),
                        group: Number(target.group),
                        side: target.side === 'right' ? 'right' : 'left'
                    }
                });
            });

            var existing = state.id ? this._schemes.find(function (s) { return s.id === state.id; }) : null;

            return {
                version: 1,
                id: existing ? existing.id : randId('sw_map_'),
                name: state.name,
                type: 'mapping',
                description: state.description,
                createdAt: existing ? existing.createdAt : Date.now(),
                updatedAt: Date.now(),
                assignments: assignments
            };
        },

        saveMapFromEditor() {
            this.readMapMeta();
            var scheme = this.mappingSchemeFromEditor();
            if (!scheme) return;

            try {
                this.computeMappingScheme(scheme, this.getLayout());
            } catch (e) {
                this.toast(e.message, true);
                return;
            }

            this.upsertScheme(scheme, this._mapEdit && this._mapEdit.id ? 'scheme.update' : 'scheme.create');
            this.toast('手工映射方案已保存');
            this.showSchemes();
        },

        previewMapFromEditor() {
            this.readMapMeta();
            var scheme = this.mappingSchemeFromEditor();
            if (!scheme) return;

            var layout;
            var assignments;
            try {
                layout = this.getLayout();
                assignments = this.computeMappingScheme(scheme, layout);
            } catch (e) {
                this.toast(e.message, true);
                return;
            }

            this._preview = {
                scheme: scheme,
                layout: layout,
                assignments: assignments,
                persistOnApply: true,
                title: scheme.name,
                description: scheme.description
            };
            this.showPreview();
        },

        // ----------------------------------------------------------
        // 预览 / 应用
        // ----------------------------------------------------------

        startPreview(id) {
            var scheme = this._schemes.find(function (s) { return s.id === id; });
            if (!scheme) return;

            var layout;
            var assignments;
            try {
                layout = this.getLayout();
                assignments = scheme.type === 'mapping'
                    ? this.computeMappingScheme(scheme, layout)
                    : this.computeRuleScheme(scheme, layout);
            } catch (e) {
                this.toast(e.message, true);
                return;
            }

            this._preview = {
                scheme: scheme,
                layout: layout,
                assignments: assignments,
                persistOnApply: false,
                title: scheme.name,
                description: scheme.description
            };
            this.showPreview();
        },

        showPreview() {
            var preview = this._preview;
            if (!preview) return;

            var layout = preview.layout;
            var content = this.content();

            var currentMap = this.slotMapFromLayout(layout);
            var targetMap = this.slotMapFromAssignments(preview.assignments);
            var changedNames = new Set();
            var moved = 0;

            preview.assignments.forEach(function (a) {
                if (a.target.row !== a.source.row || a.target.group !== a.source.group || a.target.side !== a.source.side) {
                    moved += 1;
                    changedNames.add(a.name);
                }
            });

            var frozen = preview.scheme.type === 'rule'
                ? new Set((preview.scheme.rules && preview.scheme.rules.frozenRows || []).map(Number))
                : new Set();

            var currentHtml = this.renderRoomMap(layout, currentMap, {
                changedNames: changedNames,
                frozenRows: frozen,
                showNames: true,
                legend: true
            });
            var targetHtml = this.renderRoomMap(layout, targetMap, {
                changedNames: changedNames,
                frozenRows: frozen,
                showNames: true,
                legend: true
            });

            var details = '';
            if (preview.scheme.type === 'rule' && preview.scheme.rules && preview.scheme.rules.special) {
                var sp = preview.scheme.rules.special;
                if (sp.names && sp.names.length) {
                    details = '特殊学生：' + sp.names.join('、') + '；固定第' + int(sp.fixedRow, 5) +
                        '排，所在组第' + (sp.swapRows || []).join('、') + '排互换。';
                }
            }

            content.innerHTML = '' +
                '<div class="seat-swap-toolbar">' +
                    '<button type="button" class="seat-swap-btn" data-act="back">← 返回方案列表</button>' +
                '</div>' +
                '<div class="seat-swap-preview-head">' +
                    '<div class="seat-swap-preview-title">' + esc(preview.title || '换座预览') +
                        ' <small>将移动 ' + moved + ' 人</small></div>' +
                    '<div class="seat-swap-form-actions">' +
                        '<button type="button" class="seat-swap-btn primary" data-act="apply-preview">确认应用</button>' +
                        '<button type="button" class="seat-swap-btn" data-act="preview-to-manual">转换成手工映射</button>' +
                        '<button type="button" class="seat-swap-btn" data-act="back">取消</button>' +
                    '</div>' +
                '</div>' +
                (details ? '<div class="seat-swap-form-note" style="margin-bottom:10px">' + esc(details) + '</div>' : '') +
                '<div class="seat-swap-form-note" style="margin-bottom:10px">' +
                    (layout.podiumIndex === layout.rows.length - 1
                        ? '预览与座位表展示页方向一致：讲台 / 教室前侧在下方，第 1 排紧挨讲台，向上依次到第 8 排。'
                        : '预览与座位表展示页方向一致：讲台 / 教室前侧在上方，第 1 排紧挨讲台，向下依次到第 8 排。') +
                    '左侧为门（1组侧），右侧为窗（4组侧 / 讲台侧）。</div>' +
                '<div class="seat-swap-preview-cols">' +
                    '<div class="seat-swap-preview-col"><h5>当前座位 <span>' + esc(formatTime(Date.now())) + '</span></h5>' +
                        currentHtml + '</div>' +
                    '<div class="seat-swap-preview-col"><h5>换座后 <span>绿色 = 移动</span></h5>' +
                        targetHtml + '</div>' +
                '</div>' +
                '<div class="seat-swap-form-note">应用前会自动把当前座位表存一份备份；最近保留 ' + MAX_BACKUPS + ' 份。</div>';
        },

        renderRoomMap(layout, slotMap, options) {
            options = options || {};

            var groups = layout.groups;
            var gridStyle = 'grid-template-columns:44px repeat(' + groups.length + ',minmax(0,1fr))';
            var changedNames = options.changedNames || new Set();
            var frozenRows = options.frozenRows || new Set();
            var slotAttrs = !!options.slotAttrs;

            var html = '<div class="seat-swap-room">' +
                '<div class="seat-swap-room-side left"><span>门</span><small>1组侧</small></div>' +
                '<div class="seat-swap-room-main">';

            html += '<div class="seat-swap-room-head" style="' + gridStyle + '"><span></span>';
            groups.forEach(function (group) {
                html += '<span>' + group.index + '组</span>';
            });
            html += '</div>';

            var displayRows = layout.displayRows || layout.physicalRows.map(function (pr) {
                return { kind: 'row', phys: pr.phys, dataIndex: pr.dataIndex };
            });

            displayRows.forEach(function (entry) {
                if (entry.kind === 'podium') {
                    html += '<div class="seat-swap-room-row podium" style="' + gridStyle + '">' +
                        '<span class="seat-swap-room-row-label">讲台</span>';

                    groups.forEach(function (group) {
                        html += '<div class="seat-swap-room-group">';
                        ['left', 'right'].forEach(function (side) {
                            var isPodium = layout.podium &&
                                layout.podium.group === group.index &&
                                layout.podium.side === side;

                            html += '<div class="seat-swap-room-seat' +
                                (isPodium ? ' podium' : ' empty') + '"' +
                                (slotAttrs && isPodium ? ' data-slot="podium"' : '') + '>' +
                                (isPodium && options.showNames !== false ? '讲台' : '') +
                            '</div>';
                        });
                        html += '</div>';
                    });

                    html += '</div>';
                    return;
                }

                var phys = entry.phys;
                html += '<div class="seat-swap-room-row" style="' + gridStyle + '">' +
                    '<span class="seat-swap-room-row-label">第' + phys + '排</span>';

                groups.forEach(function (group) {
                    html += '<div class="seat-swap-room-group">';
                    ['left', 'right'].forEach(function (side) {
                        var key = seatKey(phys, group.index, side);
                        var name = slotMap[key] || '';
                        var classes = 'seat-swap-room-seat' + (name ? '' : ' empty') +
                            (name && changedNames.has(name) ? ' changed' : '') +
                            (frozenRows.has(phys) ? ' frozen' : '');
                        var text = options.showNames === false ? '' : (name || '·');

                        html += '<div class="' + classes + '"' +
                            (slotAttrs ? ' data-slot="' + key + '"' : '') + '>' +
                            esc(text) + '</div>';
                    });
                    html += '</div>';
                });

                html += '</div>';
            });

            html += '</div>' +
                '<div class="seat-swap-room-side right"><span>窗</span><small>' +
                    groups.length + '组侧</small></div>' +
            '</div>';

            if (options.legend) {
                html += '<div class="seat-swap-room-legend">' +
                    '<span><i class="changed"></i>绿色 = 移动</span>' +
                    '<span><i class="frozen"></i>虚线 = 冻结排</span>' +
                    '<span>门 ← · → 窗（讲台侧）</span>' +
                '</div>';
            }

            return html;
        },

        async applyPreview() {
            var preview = this._preview;
            if (!preview || this._applying) return;

            if (!this.canApply()) {
                this.toast('本地服务未连接，暂时无法应用换座（请先启动 LocalDataServer）', true);
                return;
            }

            var newSeatmap;
            try {
                newSeatmap = this.buildRows(preview.assignments, preview.layout);
            } catch (e) {
                this.toast(e.message, true);
                return;
            }

            if (!confirm('确认应用「' + (preview.title || '换座方案') + '」？\n应用前会自动备份当前座位表。')) {
                return;
            }

            this._applying = true;

            try {
                await this.animateStudents(preview);
            } catch (e) {
                console.warn('[SeatSwap] 换座动画失败，继续应用：', e);
                this.removeAnimOverlay();
            }

            if (preview.persistOnApply) {
                this.upsertScheme(preview.scheme, preview.scheme.id && this._schemes.some(function (s) {
                    return s.id === preview.scheme.id;
                }) ? 'scheme.update' : 'scheme.create');
            }

            var data = {
                version: 2,
                cols: newSeatmap.cols,
                rows: newSeatmap.rows
            };

            var backupId = this.pushBackup('应用换座方案「' + (preview.title || '') + '」', preview.scheme.id);
            var operator = this.operator();

            try {
                App.ModalSeating.data = App.ModalSeating.normalize
                    ? App.ModalSeating.normalize(data)
                    : data;
                App.ModalSeating.save();
                App.ModalSeating.render();
                App.ModalSeating.scheduleLayout?.();
            } catch (e) {
                this._applying = false;
                this.toast('写入座位表失败：' + (e.message || e), true);
                return;
            }

            this.pushAudit('seatmap.apply', '应用换座方案，移动 ' +
                preview.assignments.filter(function (a) {
                    return a.target.row !== a.source.row || a.target.group !== a.source.group ||
                        a.target.side !== a.source.side;
                }).length + ' 人', {
                schemeId: preview.scheme.id,
                schemeName: preview.title,
                backupId: backupId,
                details: { operator: operator.name }
            });

            this.syncSeatLabels();
            this.toast('换座方案已应用');
            this._applying = false;
            var self = this;
            setTimeout(function () { self.close(true); }, 500);
        },

        prefersReducedMotion() {
            try {
                return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            } catch (e) {
                return false;
            }
        },

        removeAnimOverlay() {
            var overlay = this.el.layer.querySelector('.seat-swap-anim-overlay');
            if (overlay) overlay.remove();
            this._animating = false;
        },

        async animateStudents(preview) {
            if (this.prefersReducedMotion() || typeof Element.prototype.animate !== 'function') return;

            var moved = preview.assignments.filter(function (a) {
                return a.target.row !== a.source.row || a.target.group !== a.source.group ||
                    a.target.side !== a.source.side;
            });
            if (!moved.length) return;

            var layout = preview.layout;
            var targetMap = this.slotMapFromAssignments(preview.assignments);
            var frozen = preview.scheme.type === 'rule'
                ? new Set((preview.scheme.rules && preview.scheme.rules.frozenRows || []).map(Number))
                : new Set();

            var overlay = document.createElement('div');
            overlay.className = 'seat-swap-anim-overlay';
            overlay.innerHTML = '' +
                '<div class="seat-swap-anim-head">' +
                    '<h3>正在换座…</h3>' +
                    '<span>' + moved.length + ' 名学生会移动到新座位</span>' +
                '</div>' +
                '<div class="seat-swap-anim-stage" id="seatSwapAnimStage">' +
                    '<div class="seat-swap-anim-room">' +
                        this.renderRoomMap(layout, targetMap, {
                            changedNames: new Set(),
                            frozenRows: frozen,
                            showNames: true,
                            slotAttrs: true
                        }) +
                    '</div>' +
                    '<svg class="seat-swap-anim-svg" id="seatSwapAnimSvg"></svg>' +
                    '<div class="seat-swap-anim-tokens" id="seatSwapAnimTokens"></div>' +
                '</div>' +
                '<div class="seat-swap-anim-foot">姓名牌会从当前座位移动到新座位；动画结束后自动保存。</div>';

            this.el.layer.appendChild(overlay);
            this._animating = true;

            await new Promise(function (resolve) {
                requestAnimationFrame(function () { requestAnimationFrame(resolve); });
            });

            var stage = overlay.querySelector('#seatSwapAnimStage');
            var tokensLayer = overlay.querySelector('#seatSwapAnimTokens');
            var svg = overlay.querySelector('#seatSwapAnimSvg');
            var stageRect = stage.getBoundingClientRect();
            var animations = [];

            if (svg) {
                svg.setAttribute('viewBox', '0 0 ' + Math.max(1, stageRect.width) + ' ' + Math.max(1, stageRect.height));
            }

            moved.forEach(function (assignment, index) {
                var sourceKey = seatKey(assignment.source.row, assignment.source.group, assignment.source.side);
                var targetKey = seatKey(assignment.target.row, assignment.target.group, assignment.target.side);
                var sourceEl = overlay.querySelector('[data-slot="' + sourceKey + '"]');
                var targetEl = overlay.querySelector('[data-slot="' + targetKey + '"]');
                if (!sourceEl || !targetEl) return;

                var sourceRect = sourceEl.getBoundingClientRect();
                var targetRect = targetEl.getBoundingClientRect();
                if (!sourceRect.width || !targetRect.width) return;

                var token = document.createElement('div');
                token.className = 'seat-swap-room-seat seat-swap-anim-token flying';
                token.textContent = assignment.name;
                token.style.left = (sourceRect.left - stageRect.left) + 'px';
                token.style.top = (sourceRect.top - stageRect.top) + 'px';
                token.style.width = sourceRect.width + 'px';
                token.style.height = sourceRect.height + 'px';
                tokensLayer.appendChild(token);

                var dx = targetRect.left - sourceRect.left;
                var dy = targetRect.top - sourceRect.top;

                if (svg) {
                    var line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
                    line.setAttribute('x1', String(sourceRect.left - stageRect.left + sourceRect.width / 2));
                    line.setAttribute('y1', String(sourceRect.top - stageRect.top + sourceRect.height / 2));
                    line.setAttribute('x2', String(targetRect.left - stageRect.left + targetRect.width / 2));
                    line.setAttribute('y2', String(targetRect.top - stageRect.top + targetRect.height / 2));
                    svg.appendChild(line);
                }

                var animation = token.animate([
                    { transform: 'translate(0,0)', offset: 0 },
                    { transform: 'translate(' + (dx * 0.5) + 'px,' + (dy * 0.5 - 26) + 'px)', offset: 0.55 },
                    { transform: 'translate(' + dx + 'px,' + dy + 'px)', offset: 1 }
                ], {
                    duration: 850,
                    delay: Math.min(720, Math.max(0, (assignment.source.row - 1) * 80 + (index % 8) * 12)),
                    easing: 'cubic-bezier(.25,.8,.35,1)',
                    fill: 'forwards'
                });

                animations.push(animation.finished.catch(function () { /* ignore */ }));
            });

            await Promise.all(animations);
            await new Promise(function (resolve) { setTimeout(resolve, 160); });
            this.removeAnimOverlay();
        },

        // ----------------------------------------------------------
        // 备份恢复
        // ----------------------------------------------------------

        restoreBackup(id) {
            var item = this._history.find(function (h) { return h.id === id; });
            if (!item) { this.toast('备份不存在', true); return; }
            if (!this.canApply()) {
                this.toast('本地服务未连接，暂时无法恢复', true);
                return;
            }
            if (!confirm('恢复 ' + formatTime(item.ts) + ' 的座位表备份？\n当前座位表会先自动备份。')) return;

            var data = { version: 2, cols: int(item.cols, 19), rows: clone(item.rows) };
            var backupId = this.pushBackup('恢复备份前', '');

            try {
                App.ModalSeating.data = App.ModalSeating.normalize
                    ? App.ModalSeating.normalize(data)
                    : data;
                App.ModalSeating.save();
                App.ModalSeating.render();
                App.ModalSeating.scheduleLayout?.();
            } catch (e) {
                this.toast('恢复失败：' + (e.message || e), true);
                return;
            }

            this.pushAudit('seatmap.restore', '恢复 ' + formatTime(item.ts) + ' 的座位表备份', {
                backupId: backupId,
                details: { restoredFrom: item.id }
            });

            this.syncSeatLabels();
            this.toast('已恢复座位表备份');
            this.showSchemes();
        },

        // ----------------------------------------------------------
        // 方案 CRUD / 日志
        // ----------------------------------------------------------

        upsertScheme(scheme, action) {
            var index = this._schemes.findIndex(function (s) { return s.id === scheme.id; });
            scheme.updatedAt = Date.now();

            if (index === -1) {
                this._schemes.push(scheme);
            } else {
                this._schemes[index] = scheme;
            }

            this.saveSchemes();
            this.pushAudit(action || (index === -1 ? 'scheme.create' : 'scheme.update'),
                (index === -1 ? '创建方案「' : '编辑方案「') + scheme.name + '」', {
                schemeId: scheme.id,
                schemeName: scheme.name,
                details: { type: scheme.type }
            });

            return scheme;
        },

        duplicateScheme(id) {
            var source = this._schemes.find(function (s) { return s.id === id; });
            if (!source) return;

            var copy = clone(source);
            copy.id = randId('sw_copy_');
            copy.name = source.name + '（副本）';
            copy.createdAt = Date.now();
            copy.updatedAt = Date.now();
            this._schemes.push(copy);
            this.saveSchemes();
            this.pushAudit('scheme.duplicate', '复制方案「' + source.name + '」', {
                schemeId: copy.id,
                schemeName: copy.name
            });
            this.showSchemes();
            this.toast('已复制方案');
        },

        deleteScheme(id, el) {
            var scheme = this._schemes.find(function (s) { return s.id === id; });
            if (!scheme) return;

            if (!confirm('删除方案「' + scheme.name + '」？')) return;

            this._schemes = this._schemes.filter(function (s) { return s.id !== id; });
            this.saveSchemes();
            this.pushAudit('scheme.delete', '删除方案「' + scheme.name + '」', {
                schemeId: scheme.id,
                schemeName: scheme.name,
                details: { type: scheme.type }
            });
            if (this._editingId === id) this._editingId = '';
            this.showSchemes();
            this.toast('已删除方案');
        },

        // ----------------------------------------------------------
        // 导入 / 导出
        // ----------------------------------------------------------

        handleAction(action, el) {
            var id = el && el.dataset ? el.dataset.id : '';

            switch (action) {
                case 'close': this.close(); break;
                case 'tab': this._view = el.dataset.tab === 'audit' ? 'audit' : 'schemes';
                    this._view === 'audit' ? this.showAudit() : this.showSchemes(); break;
                case 'back': this.showSchemes(); break;
                case 'create-rule': this.showRuleEditor(''); break;
                case 'create-map': this.showMapEditor(''); break;
                case 'edit': {
                    var s = this._schemes.find(function (x) { return x.id === id; });
                    if (s) s.type === 'mapping' ? this.showMapEditor(id) : this.showRuleEditor(id);
                    break;
                }
                case 'duplicate': this.duplicateScheme(id); break;
                case 'delete': this.deleteScheme(id); break;
                case 'preview': this.startPreview(id); break;
                case 'export': this.exportScheme(id); break;
                case 'export-csv': this.exportCsv(id); break;
                case 'export-all': this.exportAllSchemes(); break;
                case 'restore': this.restoreBackup(id); break;
                case 'import': document.getElementById('seatSwapImportFile')?.click(); break;
                case 'rule-save': this.saveRuleFromForm(); break;
                case 'rule-preview': this.previewRuleFromForm(); break;
                case 'map-save': this.saveMapFromEditor(); break;
                case 'map-preview': this.previewMapFromEditor(); break;
                case 'map-reset': this.resetMap(); break;
                case 'select-student': this.selectStudent(el.dataset.name); break;
                case 'target-seat': this.assignTarget(
                    int(el.dataset.row, 0), int(el.dataset.group, 0), el.dataset.side); break;
                case 'apply-preview': this.applyPreview(); break;
                case 'preview-to-manual': this.previewToManual(); break;
                case 'audit-export-json': this.exportAudit('json'); break;
                case 'audit-export-csv': this.exportAudit('csv'); break;
                case 'audit-more': this._auditLimit += AUDIT_PAGE; this.showAudit(); break;
                case 'import-append': this.applyImport(false); break;
                case 'import-replace': this.applyImport(true); break;
                case 'import-cancel': this._pendingImport = null; this.showSchemes(); break;
            }
        },

        previewToManual() {
            var preview = this._preview;
            if (!preview) return;

            var mapping = {};
            preview.assignments.forEach(function (a) {
                mapping[a.name] = {
                    row: a.target.row,
                    group: a.target.group,
                    side: a.target.side
                };
            });

            var scheme = preview.scheme;
            this.showMapEditor('', mapping, {
                name: (scheme.name || '换座方案') + ' · 手工',
                description: scheme.description || ''
            });
        },

        exportScheme(id) {
            var scheme = this._schemes.find(function (s) { return s.id === id; });
            if (!scheme) return;

            this.downloadText(JSON.stringify(scheme, null, 2),
                '换座方案-' + safeFileName(scheme.name) + '.json', 'application/json');
            this.pushAudit('scheme.export', '导出方案「' + scheme.name + '」', {
                schemeId: scheme.id,
                schemeName: scheme.name
            });
        },

        exportAllSchemes() {
            var bundle = { version: 1, exportedAt: Date.now(), schemes: this._schemes };
            this.downloadText(JSON.stringify(bundle, null, 2),
                '换座方案-全部-' + dateStamp() + '.json', 'application/json');
            this.pushAudit('scheme.export', '导出全部 ' + this._schemes.length + ' 个方案', {
                details: { count: this._schemes.length }
            });
        },

        exportCsv(id) {
            var scheme = this._schemes.find(function (s) { return s.id === id; });
            if (!scheme) return;

            var assignments;
            try {
                var layout = this.getLayout();
                assignments = scheme.type === 'mapping'
                    ? this.computeMappingScheme(scheme, layout)
                    : this.computeRuleScheme(scheme, layout);
            } catch (e) {
                this.toast(e.message, true);
                return;
            }

            var lines = ['姓名,目标排,目标组,左右'];
            assignments.forEach(function (a) {
                lines.push([
                    csvCell(a.name),
                    a.target.row,
                    a.target.group,
                    a.target.side === 'left' ? '左' : '右'
                ].join(','));
            });

            this.downloadText(lines.join('\n'), '换座映射-' + safeFileName(scheme.name) + '.csv', 'text/csv');
            this.pushAudit('seatmap.exportMap', '导出方案「' + scheme.name + '」的 CSV 映射', {
                schemeId: scheme.id,
                schemeName: scheme.name
            });
        },

        async handleImportFile(file) {
            try {
                var text = await file.text();
                var parsed = this.parseImportText(text, file.name);
                this._pendingImport = { schemes: parsed.schemes, file: file.name, source: parsed.source };
                this.showImportConfirm();
            } catch (e) {
                this.toast('导入失败：' + (e.message || e), true);
            }
        },

        parseImportText(text, fileName) {
            text = String(text || '').replace(/^\uFEFF/, '');
            var lower = String(fileName || '').toLowerCase();
            if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
                return { source: 'csv', schemes: [this.parseCsvScheme(text, fileName)] };
            }

            var data = JSON.parse(text);
            var schemes = [];

            if (Array.isArray(data)) {
                schemes = data;
            } else if (Array.isArray(data.schemes)) {
                schemes = data.schemes;
            } else if (data && (data.type === 'rule' || data.type === 'mapping' || Array.isArray(data.assignments))) {
                schemes = [data];
            } else {
                throw new Error('JSON 里没有找到方案');
            }

            var importedIds = new Set();
            schemes = schemes.map(function (scheme) {
                if (!scheme || typeof scheme !== 'object') throw new Error('方案格式无效');
                if (scheme.type !== 'rule' && scheme.type !== 'mapping') {
                    throw new Error('方案类型必须是 rule 或 mapping');
                }
                if (!scheme.name) scheme.name = '导入的换座方案';
                if (!scheme.id || importedIds.has(scheme.id) ||
                    this._schemes.some(function (s) { return s.id === scheme.id; })) {
                    scheme.id = randId(scheme.type === 'mapping' ? 'sw_map_' : 'sw_rule_');
                }
                importedIds.add(scheme.id);
                scheme.version = 1;
                return scheme;
            }, this);

            return { source: 'json', schemes: schemes };
        },

        parseCsvScheme(text, fileName) {
            var lines = String(text || '').split(/\r?\n/).map(function (line) {
                return line.trim();
            }).filter(function (line) {
                return line && line.charAt(0) !== '#';
            });

            if (!lines.length) throw new Error('CSV 是空的');
            var header = splitCsvLine(lines[0]);
            var normalized = header.map(function (h) { return String(h).trim(); });
            var hasHeader = normalized.some(function (h) { return h.indexOf('姓名') >= 0 || h.toLowerCase() === 'name'; });
            var start = hasHeader ? 1 : 0;

            if (hasHeader && normalized.length < 4) throw new Error('CSV 需要四列：姓名,目标排,目标组,左右');

            var assignments = [];
            for (var i = start; i < lines.length; i++) {
                var fields = splitCsvLine(lines[i]);
                if (!fields.length || !String(fields[0] || '').trim()) continue;
                var name = String(fields[0]).trim();
                var row = int(fields[1], 0);
                var group = int(fields[2], 0);
                var sideText = String(fields[3] || '').trim();
                var side = /右|right|r/i.test(sideText) ? 'right' : 'left';

                if (!row || !group) throw new Error('CSV 第 ' + (i + 1) + ' 行的排/组无效');
                assignments.push({
                    name: name,
                    target: { row: row, group: group, side: side }
                });
            }

            var layout = this.getLayout();
            var scheme = {
                version: 1,
                id: randId('sw_map_'),
                name: '导入映射 ' + dateStamp(),
                type: 'mapping',
                description: '从 CSV「' + (fileName || '') + '」导入，共 ' + assignments.length + ' 条映射',
                createdAt: Date.now(),
                updatedAt: Date.now(),
                assignments: assignments
            };

            this.computeMappingScheme(scheme, layout);
            return scheme;
        },

        showImportConfirm() {
            var pending = this._pendingImport;
            if (!pending) return;

            this._view = 'schemes';
            this.renderTabs();
            var content = this.content();
            var names = pending.schemes.map(function (s) { return s.name; });

            content.innerHTML = '' +
                '<div class="seat-swap-toolbar"><button type="button" class="seat-swap-btn" data-act="back">← 返回</button></div>' +
                '<div class="seat-swap-form">' +
                    '<div class="seat-swap-section-title">导入 ' + pending.schemes.length + ' 个方案</div>' +
                    '<div class="seat-swap-form-note">来源：' + esc(pending.file) + '<br>' +
                        '方案：' + names.map(esc).join('、') + '</div>' +
                    '<div class="seat-swap-form-actions">' +
                        '<button type="button" class="seat-swap-btn primary" data-act="import-append">追加导入</button>' +
                        '<button type="button" class="seat-swap-btn danger" data-act="import-replace">替换全部方案</button>' +
                        '<button type="button" class="seat-swap-btn" data-act="import-cancel">取消</button>' +
                    '</div>' +
                '</div>';
        },

        applyImport(replace) {
            var pending = this._pendingImport;
            if (!pending) return;

            if (replace && !confirm('替换全部已有方案？此操作会删除现有 ' + this._schemes.length + ' 个方案。')) return;

            if (replace) this._schemes = [];
            var imported = pending.schemes;
            this._schemes = this._schemes.concat(imported);
            this.saveSchemes();
            this.pushAudit('scheme.import', '导入 ' + imported.length + ' 个方案，' +
                (replace ? '替换全部' : '追加'), {
                details: { count: imported.length, replace: !!replace, names: imported.map(function (s) { return s.name; }) }
            });

            this._pendingImport = null;
            this.toast('已导入 ' + imported.length + ' 个方案');
            this.showSchemes();
        },

        // ----------------------------------------------------------
        // 操作记录
        // ----------------------------------------------------------

        showAudit() {
            this._view = 'audit';
            this.renderTabs();
            var content = this.content();
            var self = this;

            var items = this._audit;
            var filtered = items.filter(function (item) {
                if (self._auditAction && item.action !== self._auditAction) return false;
                if (!self._auditSearch) return true;
                var text = [
                    formatTime(item.ts),
                    item.operator && item.operator.name,
                    ACTION_LABELS[item.action] || item.action,
                    item.schemeName,
                    item.summary
                ].join(' ').toLowerCase();
                return text.indexOf(self._auditSearch.toLowerCase()) >= 0;
            });

            var actionOptions = '<option value="">全部动作</option>' + Object.keys(ACTION_LABELS).map(function (key) {
                return '<option value="' + key + '"' + (self._auditAction === key ? ' selected' : '') + '>' +
                    ACTION_LABELS[key] + '</option>';
            }).join('');

            var html = '<div class="seat-swap-audit-toolbar">' +
                '<input class="seat-swap-input" id="seatSwapAuditSearch" placeholder="搜索操作人 / 方案 / 摘要" value="' +
                    esc(this._auditSearch) + '">' +
                '<select class="seat-swap-select" id="seatSwapAuditAction">' + actionOptions + '</select>' +
                '<button type="button" class="seat-swap-btn" data-act="audit-export-json">导出 JSON</button>' +
                '<button type="button" class="seat-swap-btn" data-act="audit-export-csv">导出 CSV</button>' +
            '</div>';

            html += '<div class="seat-swap-section-hint" style="margin-bottom:8px">' +
                '共 ' + filtered.length + ' 条，最多保留 ' + MAX_AUDIT + ' 条。未登录操作记为“未登录”，需配合教室监控核对。</div>';

            if (!filtered.length) {
                html += '<div class="seat-swap-audit-empty">没有匹配的操作记录</div>';
            } else {
                html += '<div class="seat-swap-audit-list">';
                filtered.slice(0, this._auditLimit).forEach(function (item) {
                    var operator = item.operator && item.operator.name ? item.operator.name : '未登录';
                    var scheme = item.schemeName || '';
                    var extra = [];
                    if (item.backupId) extra.push('备份 ' + item.backupId);
                    if (scheme) extra.push(scheme);
                    html += '<div class="seat-swap-audit-item" data-search="' +
                        esc([formatTime(item.ts), operator, ACTION_LABELS[item.action] || item.action,
                            scheme, item.summary].join(' ').toLowerCase()) + '">' +
                        '<time>' + esc(formatTime(item.ts)) + '</time>' +
                        '<span class="seat-swap-audit-operator" title="' + esc(operator) + '">' + esc(operator) + '</span>' +
                        '<span class="seat-swap-audit-action">' + esc(ACTION_LABELS[item.action] || item.action) + '</span>' +
                        '<span class="seat-swap-audit-summary" title="' + esc(item.summary || '') + '">' +
                            esc(item.summary || '') + '</span>' +
                        '<span class="seat-swap-audit-extra">' + esc(extra.join(' · ')) + '</span>' +
                    '</div>';
                });
                html += '</div>';
                if (filtered.length > this._auditLimit) {
                    html += '<div style="text-align:center;margin-top:10px">' +
                        '<button type="button" class="seat-swap-btn" data-act="audit-more">加载更多</button></div>';
                }
            }

            content.innerHTML = html;
        },

        applyAuditFilter() {
            var search = String(this._auditSearch || '').toLowerCase();
            var action = this._auditAction || '';

            document.querySelectorAll('.seat-swap-audit-item').forEach(function (item) {
                var text = item.dataset.search || '';
                var matchSearch = !search || text.indexOf(search) >= 0;
                var actionEl = item.querySelector('.seat-swap-audit-action');
                var matchAction = !action || (actionEl && actionEl.textContent === ACTION_LABELS[action]);
                item.style.display = matchSearch && matchAction ? '' : 'none';
            });
        },

        exportAudit(kind) {
            if (kind === 'csv') {
                var lines = ['时间,操作人,动作,方案,摘要'];
                this._audit.forEach(function (item) {
                    lines.push([
                        csvCell(formatTime(item.ts)),
                        csvCell(item.operator && item.operator.name || '未登录'),
                        csvCell(ACTION_LABELS[item.action] || item.action),
                        csvCell(item.schemeName || ''),
                        csvCell(item.summary || '')
                    ].join(','));
                });
                this.downloadText(lines.join('\n'), '换座操作日志-' + dateStamp() + '.csv', 'text/csv');
            } else {
                this.downloadText(JSON.stringify({ version: 1, items: this._audit }, null, 2),
                    '换座操作日志-' + dateStamp() + '.json', 'application/json');
            }

            this.pushAudit('audit.export', '导出操作日志（' + (kind === 'csv' ? 'CSV' : 'JSON') + '）', {
                details: { count: this._audit.length }
            });
        },

        // ----------------------------------------------------------
        // 座位表前后标签
        // ----------------------------------------------------------

        syncSeatLabels() {
            var stage = document.getElementById('seatStage');
            var modal = this.el.modal;
            if (!stage || !modal) return;

            var seating = App.ModalSeating;
            var rows = seating && seating.data ? seating.data.rows : [];
            if (!rows.length) return;

            var podiumIndex = -1;
            rows.forEach(function (row, idx) {
                if (Array.isArray(row) && row.some(function (c) { return c && c.t === 'p'; })) {
                    if (podiumIndex < 0) podiumIndex = idx;
                }
            });
            if (podiumIndex < 0) return;

            var podiumBottom = podiumIndex === rows.length - 1;
            var front = stage.querySelector('.seat-front-label');
            var back = stage.querySelector('.seat-back-label');
            if (!front || !back) return;

            if (podiumBottom) {
                front.textContent = '教室后侧';
                front.classList.add('is-back');
                front.classList.remove('is-front');
                back.textContent = '教室前侧 · 黑板 / 讲台';
                back.classList.add('is-front');
                back.classList.remove('is-back');
            } else {
                front.textContent = '教室前侧 · 黑板 / 讲台';
                front.classList.add('is-front');
                front.classList.remove('is-back');
                back.textContent = '教室后侧';
                back.classList.add('is-back');
                back.classList.remove('is-front');
            }
        },

        // ----------------------------------------------------------
        // 下载工具
        // ----------------------------------------------------------

        downloadText(text, name, type) {
            var blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = name;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
        }
    };

    function seatKey(row, group, side) {
        return row + ':' + group + ':' + side;
    }

    function csvCell(value) {
        var text = String(value === undefined || value === null ? '' : value);
        return '"' + text.replace(/"/g, '""') + '"';
    }

    function splitCsvLine(line) {
        var out = [];
        var current = '';
        var quoted = false;
        for (var i = 0; i < line.length; i++) {
            var ch = line[i];
            if (ch === '"') {
                if (quoted && line[i + 1] === '"') {
                    current += '"';
                    i += 1;
                } else {
                    quoted = !quoted;
                }
            } else if (ch === ',' && !quoted) {
                out.push(current);
                current = '';
            } else {
                current += ch;
            }
        }
        out.push(current);
        return out;
    }

    function safeFileName(value) {
        return String(value || '换座方案').replace(/[\\/:*?"<>|]/g, '-').slice(0, 40);
    }

    function dateStamp() {
        var d = new Date();
        var pad = function (n) { return String(n).padStart(2, '0'); };
        return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
            '-' + pad(d.getHours()) + pad(d.getMinutes());
    }
})();
