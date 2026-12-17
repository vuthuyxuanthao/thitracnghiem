import { apiRequest, getTeacherToken, setTeacherToken, downloadTeacherFile, isGasBackend } from './api.js?v=20261217b';
import { renderReviewItemsHtml } from './student.js?v=20261217b';
import { parseDocxExamBuffer, buildSampleDocxBytes } from './docx_import.js?v=20261217b';
import {
  escapeHtml,
  formatDateTime,
  formatDuration,
  questionTypeLabel,
  showToast,
  openModal,
  closeModal,
  confirmDialog,
  DEFAULT_THEME_COLOR,
  resolveThemeColor,
  applyThemeColor,
  withBusyButton,
  copyText,
  compressImageFileToDataUrl,
  isSafeImageUrl,
  distributeExamTotalPoints,
} from './utils.js?v=20261217b';

const THEME_COLOR_OPTIONS = [
  { color: '#0d9488', label: 'Xanh Mint' },
  { color: '#10b981', label: 'Xanh Ngọc bích' },
  { color: '#16a34a', label: 'Xanh Lá tươi' },
  { color: '#65a30d', label: 'Xanh Cốm' },
  { color: '#0284c7', label: 'Xanh Dương trời' },
  { color: '#2563eb', label: 'Xanh Coban' },
  { color: '#4f46e5', label: 'Xanh Chàm' },
  { color: '#7c3aed', label: 'Tím Hoa cà' },
  { color: '#9333ea', label: 'Tím Violet' },
  { color: '#c026d3', label: 'Hồng Tím' },
  { color: '#db2777', label: 'Hồng Cánh sen' },
  { color: '#e11d48', label: 'Đỏ Ruby' },
  { color: '#ea580c', label: 'Cam Rực' },
  { color: '#d97706', label: 'Vàng Hổ phách' },
  { color: '#0891b2', label: 'Xanh Lơ Cyan' },
  { color: '#475569', label: 'Xám Đá' },
];
const THEME_COLORS = THEME_COLOR_OPTIONS.map((item) => item.color);
const TEACHER_CACHE_TTL_MS = 25000;
const TEACHER_CACHE_PREFIX = 'exam_tc_v2_';
const TEACHER_PERSIST_KEYS = new Set(['classes', 'exams', 'me_meta']);

function invalidatePublicExamsCache() {
  try {
    localStorage.removeItem('cache_public_exams_v2');
  } catch {}
  try {
    const toClear = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith('cache_public_exam_')) toClear.push(k);
    }
    toClear.forEach((k) => sessionStorage.removeItem(k));
  } catch {}
}

function readTeacherCache(key) {
  try {
    const store = TEACHER_PERSIST_KEYS.has(key) ? localStorage : sessionStorage;
    const raw = store.getItem(`${TEACHER_CACHE_PREFIX}${key}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeTeacherCache(key, data) {
  try {
    const store = TEACHER_PERSIST_KEYS.has(key) ? localStorage : sessionStorage;
    store.setItem(
      `${TEACHER_CACHE_PREFIX}${key}`,
      JSON.stringify({ fetchedAt: Date.now(), data })
    );
  } catch {
    // Ignore storage quota overflow
  }
}

function clearTeacherCaches() {
  for (const store of [sessionStorage, localStorage]) {
    try {
      const keysToRemove = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && (k.startsWith(TEACHER_CACHE_PREFIX) || k.startsWith('exam_tc_v1_'))) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => store.removeItem(k));
    } catch {
      // Ignore storage error
    }
  }
}

function computeLocalSubmissionStats(rows) {
  const count = rows.length;
  if (count === 0) {
    return { count: 0, avgScore10: 0, maxScore10: 0, minScore10: 0, passRate: 0 };
  }
  let sum = 0;
  let max = -Infinity;
  let min = Infinity;
  let pass = 0;
  for (const r of rows) {
    const sc = Number(r.score10) || 0;
    sum += sc;
    if (sc > max) max = sc;
    if (sc < min) min = sc;
    if (sc >= 5) pass++;
  }
  const round2 = (n) => Math.round(n * 100) / 100;
  return {
    count,
    avgScore10: round2(sum / count),
    maxScore10: round2(max),
    minScore10: round2(min),
    passRate: round2((pass / count) * 100),
  };
}

function buildSttLookupFromClasses(classes) {
  const map = new Map();
  (classes || []).forEach((cls) => {
    (cls.students || []).forEach((stu, idx) => {
      map.set(String(stu.id), idx + 1);
    });
  });
  return map;
}

function filterAndSortSubmissionsLocal(baseRows, { examId, className, searchText, sortMode, sttLookup }) {
  const clsLower = String(className || '').trim().toLowerCase();
  const qLower = String(searchText || '').trim().toLowerCase();
  const filtered = baseRows.filter((r) => {
    if (examId && String(r.examId) !== String(examId)) return false;
    if (clsLower && String(r.studentClass || '').toLowerCase() !== clsLower) return false;
    if (qLower) {
      const hay = `${r.studentName || ''} ${r.studentCode || ''} ${r.studentClass || ''}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  const getOrder = (r) => {
    if (r.studentOrder !== null && r.studentOrder !== undefined) return Number(r.studentOrder);
    if (sttLookup && r.studentId && sttLookup.has(String(r.studentId))) {
      return sttLookup.get(String(r.studentId));
    }
    return 999999;
  };

  filtered.sort((a, b) => {
    if (sortMode === 'time') {
      return String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''));
    }
    const cmpCls = String(a.studentClass || '').localeCompare(String(b.studentClass || ''), 'vi');
    if (cmpCls !== 0) return cmpCls;
    if (sortMode !== 'name') {
      const sttA = getOrder(a);
      const sttB = getOrder(b);
      if (sttA !== sttB) return sttA - sttB;
    }
    const cmpName = String(a.studentName || '').localeCompare(String(b.studentName || ''), 'vi');
    if (cmpName !== 0) return cmpName;
    return String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''));
  });

  return filtered;
}

/**
 * Entry point for the Teacher Portal.
 * @param {HTMLElement} app
 */
export async function renderTeacherPortal(app) {
  applyThemeColor(DEFAULT_THEME_COLOR);
  document.body.classList.add('teacher-mode');

  const token = getTeacherToken();
  if (!token) {
    renderTeacherLogin(app);
    return;
  }

  const cachedMe = readTeacherCache('me_meta')?.data;
  if (cachedMe && (readTeacherCache('classes') || readTeacherCache('exams'))) {
    // Render workspace in 0ms from cached catalog while verifying session in background
    renderTeacherWorkspace(app, cachedMe.serverUrls || [], cachedMe.spreadsheetUrl || '');
    apiRequest('/api/teacher/me', { auth: true })
      .then((me) => {
        writeTeacherCache('me_meta', {
          serverUrls: me.serverUrls || [],
          spreadsheetUrl: me.spreadsheetUrl || '',
        });
      })
      .catch((err) => {
        if (err && err.status === 401) {
          clearTeacherCaches();
          setTeacherToken('');
          renderTeacherLogin(app);
        }
      });
    return;
  }

  try {
    const me = await apiRequest('/api/teacher/me', { auth: true });
    writeTeacherCache('me_meta', {
      serverUrls: me.serverUrls || [],
      spreadsheetUrl: me.spreadsheetUrl || '',
    });
    renderTeacherWorkspace(app, me.serverUrls || [], me.spreadsheetUrl || '');
  } catch {
    clearTeacherCaches();
    renderTeacherLogin(app);
  }
}

function renderTeacherLogin(app) {
  applyThemeColor(DEFAULT_THEME_COLOR);
  app.innerHTML = `
    <div class="form-container" style="max-width:440px;margin-top:24px;">
      <div class="card form-header-card">
        <div class="school-header-title">Trường Tiểu học Hùng Vương</div>
        <h1 class="exam-title" style="font-size:22px;">Đăng nhập Giáo viên</h1>
        <form id="teacher-login-form" style="display:flex;flex-direction:column;gap:14px;margin-top:12px;">
          <div class="field">
            <label for="teacher-pin-input">Mã PIN</label>
            <input id="teacher-pin-input" type="password" class="input" placeholder="Nhập mã PIN" autocomplete="current-password" required />
            <small class="muted">PIN mặc định: 123456</small>
          </div>
          <button type="submit" class="btn btn-primary btn-lg" id="teacher-login-btn">Đăng nhập</button>
        </form>
      </div>
    </div>
  `;

  const input = document.getElementById('teacher-pin-input');
  input?.focus();

  const loginForm = document.getElementById('teacher-login-form');
  const loginBtn = document.getElementById('teacher-login-btn');
  loginForm.addEventListener('submit', (e) => {
    e.preventDefault();
    withBusyButton(
      loginBtn,
      async () => {
        try {
          const data = await apiRequest('/api/teacher/login', {
            method: 'POST',
            body: { pin: input.value },
          });
          setTeacherToken(data.token);
          writeTeacherCache('me_meta', {
            serverUrls: data.serverUrls || [],
            spreadsheetUrl: data.spreadsheetUrl || '',
          });
          showToast('Đăng nhập giáo viên thành công!', 'success');
          renderTeacherWorkspace(app, data.serverUrls || [], data.spreadsheetUrl || '');
        } catch (err) {
          showToast(err.message, 'error');
        }
      },
      'Đang đăng nhập...'
    );
  });
}

function renderTeacherWorkspace(app, serverUrls, spreadsheetUrl = '') {
  const cachedClasses = readTeacherCache('classes');
  const cachedExams = readTeacherCache('exams');
  const cachedAllSubs = readTeacherCache('subs_ALL');

  const state = {
    tab: 'exams', // 'exams' | 'open-classes' | 'classes' | 'submissions' | 'settings'
    editingExam: null,
    exams: cachedExams?.data || [],
    examsFetchedAt: cachedExams?.fetchedAt || 0,
    classes: cachedClasses?.data || [],
    classesFetchedAt: cachedClasses?.fetchedAt || 0,
    selectedOpenClassIds: [],
    classSearchText: '',
    classFilterId: '',
    selectedExamId: '',
    selectedClass: '',
    searchText: '',
    sortMode: 'class', // 'class' | 'name' | 'time'
    draftExamId: '',
    draftClass: '',
    draftSearchText: '',
    draftSortMode: 'class',
    showQuestionStats: false,
    submissionsByExam: cachedAllSubs ? { ALL: cachedAllSubs } : {},
    qStatsByScope: {},
    prefetchStarted: false,
  };

  function invalidateClassCache() {
    state.classesFetchedAt = 0;
    invalidatePublicExamsCache();
  }

  function invalidateExamCache() {
    state.examsFetchedAt = 0;
    invalidatePublicExamsCache();
  }

  function invalidateSubmissionsCache(examId = '') {
    if (!examId) {
      state.submissionsByExam = {};
      state.qStatsByScope = {};
      try {
        for (let i = sessionStorage.length - 1; i >= 0; i--) {
          const k = sessionStorage.key(i);
          if (k && k.startsWith(`${TEACHER_CACHE_PREFIX}subs_`)) sessionStorage.removeItem(k);
        }
      } catch {}
    } else {
      delete state.submissionsByExam[examId];
      delete state.submissionsByExam.ALL;
      Object.keys(state.qStatsByScope).forEach((k) => {
        if (k.startsWith(`${examId}::`)) delete state.qStatsByScope[k];
      });
    }
  }

  let classesPromise = null;
  async function refreshClasses(force = false) {
    if (!force && state.classes.length > 0 && Date.now() - state.classesFetchedAt < TEACHER_CACHE_TTL_MS) {
      return state.classes;
    }
    if (classesPromise && !force) return classesPromise;
    classesPromise = apiRequest('/api/teacher/classes', { auth: true })
      .then((res) => {
        state.classes = res.classes || [];
        state.classesFetchedAt = Date.now();
        writeTeacherCache('classes', state.classes);
        return state.classes;
      })
      .finally(() => {
        classesPromise = null;
      });
    return classesPromise;
  }

  let examsPromise = null;
  async function refreshExams(force = false) {
    if (!force && state.exams.length > 0 && Date.now() - state.examsFetchedAt < TEACHER_CACHE_TTL_MS) {
      return state.exams;
    }
    if (examsPromise && !force) return examsPromise;
    examsPromise = apiRequest('/api/teacher/exams', { auth: true })
      .then((res) => {
        state.exams = res.exams || [];
        state.examsFetchedAt = Date.now();
        writeTeacherCache('exams', state.exams);
        return state.exams;
      })
      .finally(() => {
        examsPromise = null;
      });
    return examsPromise;
  }

  function getCachedSubsEntry(examId) {
    const key = examId || 'ALL';
    if (state.submissionsByExam[key]) return state.submissionsByExam[key];
    const stored = readTeacherCache(`subs_${key}`);
    if (stored) {
      state.submissionsByExam[key] = stored;
      return stored;
    }
    return null;
  }

  async function fetchSubmissionsForExam(examId = '', force = false) {
    const key = examId || 'ALL';
    const existing = getCachedSubsEntry(examId);
    if (!force && existing && Date.now() - existing.fetchedAt < TEACHER_CACHE_TTL_MS) {
      return existing.data;
    }
    const params = new URLSearchParams();
    if (examId) params.set('examId', examId);
    params.set('sort', 'class');
    const data = await apiRequest(`/api/teacher/submissions?${params.toString()}`, { auth: true });
    const entry = { fetchedAt: Date.now(), data };
    state.submissionsByExam[key] = entry;
    if (examId && data.questionStats) {
      state.qStatsByScope[`${examId}::`] = data.questionStats;
    }
    writeTeacherCache(`subs_${key}`, data);
    return data;
  }

  function warmSubmissionsInBackground() {
    if (state.prefetchStarted) return;
    state.prefetchStarted = true;
    const allEntry = getCachedSubsEntry('');
    if (allEntry && Date.now() - allEntry.fetchedAt < TEACHER_CACHE_TTL_MS) return;
    setTimeout(() => {
      if (state.tab === 'exams' && !state.editingExam) {
        fetchSubmissionsForExam('', false).catch(() => {});
      }
    }, 150);
  }

  async function renderShell() {
    if (state.editingExam) {
      if (state.classes.length === 0) {
        await refreshClasses().catch(() => {});
      }
      renderExamBuilder(app, state.editingExam, state.classes, {
        onCancel: () => {
          state.editingExam = null;
          renderShell();
        },
        onSaved: () => {
          state.editingExam = null;
          invalidateExamCache();
          invalidateSubmissionsCache();
          state.tab = 'exams';
          renderShell();
        },
      });
      return;
    }

    applyThemeColor(DEFAULT_THEME_COLOR);
    const examCountBadge = state.exams.length > 0 ? `<span class="tab-badge">${state.exams.length} đề</span>` : '';
    const openClassCount = state.classes.filter((c) => c.isOpenForExam).length;
    const openClassBadge =
      state.classes.length > 0 ? `<span class="tab-badge">${openClassCount} mở</span>` : '';
    const classCountBadge = state.classes.length > 0 ? `<span class="tab-badge">${state.classes.length} lớp</span>` : '';

    app.innerHTML = `
      <div class="wide-container">
        <div class="card teacher-hero-bar">
          <div>
            <div class="school-header-title" style="margin-bottom:2px;">Trường Tiểu học Hùng Vương</div>
            <h1 style="margin:0;font-size:22px;">Không gian Quản trị Giáo viên</h1>
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-primary" id="new-exam-btn">+ Tạo đề thi mới</button>
            <button type="button" class="btn btn-soft" id="upload-docx-hero-btn">Upload đề (.docx)</button>
            <a href="#/" class="btn btn-back">Trang Học sinh</a>
            <button type="button" class="btn btn-exit" id="teacher-logout-btn">Đăng xuất</button>
          </div>
        </div>

        <nav class="teacher-tabs" role="tablist" aria-label="Menu chức năng Giáo viên">
          <button type="button" class="tab-btn ${state.tab === 'exams' ? 'active' : ''}" data-tab="exams">Đề thi ${examCountBadge}</button>
          <button type="button" class="tab-btn ${state.tab === 'open-classes' ? 'active' : ''}" data-tab="open-classes">Mở lớp vào thi ${openClassBadge}</button>
          <button type="button" class="tab-btn ${state.tab === 'classes' ? 'active' : ''}" data-tab="classes">Lớp &amp; Học sinh ${classCountBadge}</button>
          <button type="button" class="tab-btn ${state.tab === 'submissions' ? 'active' : ''}" data-tab="submissions">Điểm &amp; Thống kê</button>
          <button type="button" class="tab-btn ${state.tab === 'settings' ? 'active' : ''}" data-tab="settings">Cài đặt &amp; Chia sẻ</button>
        </nav>

        <div id="teacher-tab-body" class="teacher-tab-stack"></div>
      </div>
    `;

    document.getElementById('new-exam-btn').addEventListener('click', () => {
      state.editingExam = createBlankExam();
      renderShell();
    });

    document.getElementById('upload-docx-hero-btn').addEventListener('click', () => {
      openDocxImportModal((importedExam) => {
        state.editingExam = importedExam;
        renderShell();
      });
    });

    const logoutBtn = document.getElementById('teacher-logout-btn');
    logoutBtn.addEventListener('click', () =>
      withBusyButton(
        logoutBtn,
        async () => {
          await apiRequest('/api/teacher/logout', { method: 'POST', auth: true }).catch(() => {});
          clearTeacherCaches();
          setTeacherToken('');
          showToast('Đã đăng xuất.', 'info');
          renderTeacherLogin(app);
        },
        'Đang thoát...'
      )
    );

    app.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tab = btn.dataset.tab;
        renderShell();
      });
    });

    const bodyEl = document.getElementById('teacher-tab-body');
    if (state.tab === 'exams') {
      await loadAndRenderExamsTab(bodyEl);
    } else if (state.tab === 'open-classes') {
      await loadAndRenderOpenClassesTab(bodyEl);
    } else if (state.tab === 'classes') {
      await loadAndRenderClassesTab(bodyEl);
    } else if (state.tab === 'submissions') {
      await loadAndRenderSubmissionsTab(bodyEl);
    } else {
      renderSettingsTab(bodyEl, serverUrls, spreadsheetUrl);
    }
  }

  function updateNavClassBadges() {
    const openBtn = app.querySelector('[data-tab="open-classes"]');
    if (openBtn) {
      const openCount = state.classes.filter((c) => c.isOpenForExam).length;
      let badge = openBtn.querySelector('.tab-badge');
      if (state.classes.length > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'tab-badge';
          openBtn.appendChild(document.createTextNode(' '));
          openBtn.appendChild(badge);
        }
        badge.textContent = `${openCount} mở`;
      } else if (badge) {
        badge.remove();
      }
    }
    const clsBtn = app.querySelector('[data-tab="classes"]');
    if (clsBtn) {
      let badge = clsBtn.querySelector('.tab-badge');
      if (state.classes.length > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'tab-badge';
          clsBtn.appendChild(document.createTextNode(' '));
          clsBtn.appendChild(badge);
        }
        badge.textContent = `${state.classes.length} lớp`;
      } else if (badge) {
        badge.remove();
      }
    }
  }

  /**
   * Dedicated tab for opening 1 or multiple classes simultaneously.
   */
  async function loadAndRenderOpenClassesTab(container, { force = false } = {}) {
    const paintOpenClassesView = () => {
      updateNavClassBadges();
      const classes = state.classes || [];
      const existingIdSet = new Set(classes.map((c) => String(c.id)));
      state.selectedOpenClassIds = (state.selectedOpenClassIds || []).filter((id) =>
        existingIdSet.has(String(id))
      );

      if (classes.length === 0) {
        container.innerHTML = `
          <section class="teacher-section teacher-section--amber">
            <div class="teacher-section-head">
              <h2 class="teacher-section-title">
                <span class="section-zone-badge">Mở lớp</span>
                <span>Mở lớp vào thi (Hỗ trợ mở nhiều lớp cùng lúc)</span>
              </h2>
              <button type="button" class="btn btn-primary btn-sm" id="goto-create-class-btn">+ Tạo Lớp &amp; HS</button>
            </div>
            <div class="teacher-section-body empty-state">
              <p>Chưa có lớp học nào. Hãy tạo lớp và nhập danh sách học sinh trước khi mở lớp vào thi.</p>
            </div>
          </section>
        `;
        container.querySelector('#goto-create-class-btn')?.addEventListener('click', () => {
          state.tab = 'classes';
          renderShell();
        });
        return;
      }

      const selectedSet = new Set(state.selectedOpenClassIds.map(String));
      const openClasses = classes.filter((c) => c.isOpenForExam);
      const grades = Array.from(new Set(classes.map((c) => Number(c.grade)).filter(Boolean))).sort(
        (a, b) => a - b
      );

      container.innerHTML = `
        <section class="teacher-section teacher-section--amber">
          <div class="teacher-section-head">
            <div class="toolbar-group">
              <h2 class="teacher-section-title">
                <span class="section-zone-badge">Khu vực 1</span>
                <span>Chọn nhiều lớp &amp; Mở thi đồng thời</span>
              </h2>
              ${
                openClasses.length > 0
                  ? `<span class="chip success">Đang mở (${openClasses.length}): ${openClasses.map((c) => escapeHtml(c.name)).join(', ')}</span>`
                  : '<span class="chip warning">Chưa có lớp nào mở thi</span>'
              }
            </div>
            <div class="toolbar-group">
              <button type="button" class="btn btn-secondary btn-sm" id="refresh-open-classes-btn">Làm mới</button>
              <button type="button" class="btn btn-back btn-sm" id="open-classes-goto-classes-btn">Quản lý Lớp &amp; HS →</button>
            </div>
          </div>
          <div class="teacher-section-body">
            <div class="open-batch-toolbar">
              <div class="toolbar-group">
                <span class="export-bar-label">Chọn nhanh:</span>
                <button type="button" class="btn btn-soft btn-sm" id="open-cls-select-all-btn">Chọn tất cả (${classes.length})</button>
                <button type="button" class="btn btn-secondary btn-sm" id="open-cls-clear-btn">Bỏ chọn</button>
                ${grades
                  .map((g) => {
                    const gradeCount = classes.filter((c) => Number(c.grade) === g).length;
                    return `<button type="button" class="filter-pill-btn" data-select-grade="${g}">+ Khối ${g} (${gradeCount})</button>`;
                  })
                  .join('')}
              </div>
              <div class="open-batch-actions">
                <span class="chip primary" id="open-cls-selected-badge">Đã chọn: ${selectedSet.size} / ${classes.length} lớp</span>
                <button type="button" class="btn btn-primary btn-sm" id="batch-open-only-btn">Mở các lớp đã chọn (Chỉ mở nhóm này)</button>
                <button type="button" class="btn btn-soft btn-sm" id="batch-open-add-btn">Mở thêm các lớp đã chọn</button>
                <button type="button" class="btn btn-exit btn-sm" id="batch-close-selected-btn">Khóa các lớp đã chọn</button>
                <button type="button" class="btn btn-danger btn-sm" id="batch-close-all-btn">Khóa tất cả lớp</button>
              </div>
            </div>
          </div>
        </section>

        <section class="teacher-section teacher-section--ocean">
          <div class="teacher-section-head">
            <h2 class="teacher-section-title">
              <span class="section-zone-badge">Khu vực 2</span>
              <span>Danh sách Lớp (${classes.length} lớp) — Tick chọn nhiều hoặc bấm Mở từng lớp</span>
            </h2>
          </div>
          <div class="teacher-section-body">
            <div class="class-quick-grid">
              ${classes
                .map((c) => {
                  const isChecked = selectedSet.has(String(c.id));
                  return `
                    <div class="class-quick-tile ${c.isOpenForExam ? 'is-open' : ''} ${
                      isChecked ? 'is-selected' : ''
                    }" data-open-tile="${escapeHtml(c.id)}">
                      <label class="class-quick-tile-head class-select-label">
                        <span class="class-select-title">
                          <input type="checkbox" class="open-class-checkbox" data-select-open-class="${escapeHtml(c.id)}" ${
                            isChecked ? 'checked' : ''
                          } />
                          <strong>Lớp ${escapeHtml(c.name)}</strong>
                        </span>
                        <span class="chip ${c.isOpenForExam ? 'success' : ''}">${
                          c.isOpenForExam ? 'ĐANG MỞ' : 'Đang khóa'
                        }</span>
                      </label>
                      <div class="muted">Khối ${c.grade} • ${c.studentCount} học sinh</div>
                      <div class="class-quick-tile-actions">
                        <button type="button" class="btn btn-sm ${
                          c.isOpenForExam ? 'btn-primary' : 'btn-soft'
                        }" data-quick-exclusive="${escapeHtml(c.id)}">
                          ${c.isOpenForExam ? 'Chỉ mở lớp này' : 'Chỉ mở lớp này'}
                        </button>
                        <button type="button" class="btn btn-sm ${
                          c.isOpenForExam ? 'btn-exit' : 'btn-secondary'
                        }" data-quick-toggle="${escapeHtml(c.id)}">
                          ${c.isOpenForExam ? 'Khóa lớp' : 'Mở thêm'}
                        </button>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        </section>
      `;

      const syncSelectionUi = () => {
        const curSet = new Set(state.selectedOpenClassIds.map(String));
        const badge = container.querySelector('#open-cls-selected-badge');
        if (badge) badge.textContent = `Đã chọn: ${curSet.size} / ${classes.length} lớp`;
        container.querySelectorAll('[data-open-tile]').forEach((tile) => {
          const cid = tile.getAttribute('data-open-tile');
          const checked = curSet.has(String(cid));
          tile.classList.toggle('is-selected', checked);
          const cb = tile.querySelector('[data-select-open-class]');
          if (cb) cb.checked = checked;
        });
      };

      container.querySelectorAll('[data-select-open-class]').forEach((cb) => {
        cb.addEventListener('change', () => {
          const cid = String(cb.dataset.selectOpenClass);
          const cur = new Set(state.selectedOpenClassIds.map(String));
          if (cb.checked) cur.add(cid);
          else cur.delete(cid);
          state.selectedOpenClassIds = Array.from(cur);
          syncSelectionUi();
        });
      });

      container.querySelector('#open-cls-select-all-btn')?.addEventListener('click', () => {
        state.selectedOpenClassIds = classes.map((c) => String(c.id));
        syncSelectionUi();
      });

      container.querySelector('#open-cls-clear-btn')?.addEventListener('click', () => {
        state.selectedOpenClassIds = [];
        syncSelectionUi();
      });

      container.querySelectorAll('[data-select-grade]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const g = Number(btn.dataset.selectGrade);
          const cur = new Set(state.selectedOpenClassIds.map(String));
          const gradeIds = classes.filter((c) => Number(c.grade) === g).map((c) => String(c.id));
          const allSelected = gradeIds.length > 0 && gradeIds.every((id) => cur.has(id));
          if (allSelected) {
            gradeIds.forEach((id) => cur.delete(id));
          } else {
            gradeIds.forEach((id) => cur.add(id));
          }
          state.selectedOpenClassIds = Array.from(cur);
          syncSelectionUi();
        });
      });

      const runBatchOpenAction = (btn, action, busyLabel, successMsgBuilder) =>
        withBusyButton(
          btn,
          async () => {
            if (action !== 'close_all' && state.selectedOpenClassIds.length === 0) {
              showToast('Vui lòng tick chọn ít nhất 1 lớp trước khi thao tác.', 'error');
              return;
            }
            try {
              const res = await apiRequest('/api/teacher/classes/open-batch', {
                method: 'POST',
                body: { classIds: state.selectedOpenClassIds, action },
                auth: true,
              });
              invalidateClassCache();
              showToast(successMsgBuilder(res), 'success');
              await loadAndRenderOpenClassesTab(container, { force: true });
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
          busyLabel
        );

      const batchOpenOnlyBtn = container.querySelector('#batch-open-only-btn');
      batchOpenOnlyBtn?.addEventListener('click', () =>
        runBatchOpenAction(
          batchOpenOnlyBtn,
          'open_only',
          'Đang mở...',
          (res) => `Đã mở ${res.openCount} lớp vào thi và khóa các lớp còn lại!`
        )
      );

      const batchOpenAddBtn = container.querySelector('#batch-open-add-btn');
      batchOpenAddBtn?.addEventListener('click', () =>
        runBatchOpenAction(
          batchOpenAddBtn,
          'open_add',
          'Đang mở thêm...',
          (res) => `Đã cập nhật: hiện có ${res.openCount} lớp đang mở thi.`
        )
      );

      const batchCloseSelBtn = container.querySelector('#batch-close-selected-btn');
      batchCloseSelBtn?.addEventListener('click', () =>
        runBatchOpenAction(
          batchCloseSelBtn,
          'close_selected',
          'Đang khóa...',
          (res) => `Đã khóa các lớp đã chọn. Còn ${res.openCount} lớp đang mở.`
        )
      );

      const batchCloseAllBtn = container.querySelector('#batch-close-all-btn');
      batchCloseAllBtn?.addEventListener('click', async () => {
        if (batchCloseAllBtn.disabled) return;
        const ok = await confirmDialog(
          'Khóa tất cả các lớp?',
          'Học sinh ở tất cả các lớp sẽ tạm thời không vào thi được cho đến khi bạn mở lại.',
          'Khóa tất cả',
          false
        );
        if (!ok) return;
        await runBatchOpenAction(
          batchCloseAllBtn,
          'close_all',
          'Đang khóa...',
          () => 'Đã khóa tất cả các lớp!'
        );
      });

      const refreshOpenBtn = container.querySelector('#refresh-open-classes-btn');
      refreshOpenBtn?.addEventListener('click', () =>
        withBusyButton(
          refreshOpenBtn,
          async () => {
            invalidateClassCache();
            await loadAndRenderOpenClassesTab(container, { force: true });
          },
          'Đang tải...'
        )
      );

      container.querySelector('#open-classes-goto-classes-btn')?.addEventListener('click', () => {
        state.tab = 'classes';
        renderShell();
      });

      bindQuickClassBarEvents(container, () => loadAndRenderOpenClassesTab(container, { force: true }));
    };

    const hasWarm = state.classesFetchedAt > 0;
    if (!force && hasWarm) {
      paintOpenClassesView();
      if (Date.now() - state.classesFetchedAt < TEACHER_CACHE_TTL_MS) return;
      const prevSnap = JSON.stringify(state.classes);
      refreshClasses(true)
        .then(() => {
          if (state.tab !== 'open-classes' || !container.isConnected) return;
          if (JSON.stringify(state.classes) !== prevSnap) {
            paintOpenClassesView();
          }
        })
        .catch(() => {});
      return;
    }

    if (!force && state.classes.length === 0) {
      container.innerHTML = `<div class="card empty-state">Đang tải danh sách lớp...</div>`;
    }
    try {
      await refreshClasses(force);
      if (state.tab === 'open-classes' && container.isConnected) {
        paintOpenClassesView();
      }
    } catch (err) {
      container.innerHTML = `<div class="card empty-state">${escapeHtml(err.message)}</div>`;
    }
  }

  function bindQuickClassBarEvents(container, reloadFn) {
    container.querySelectorAll('[data-goto-classes]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tab = 'classes';
        renderShell();
      });
    });
    container.querySelectorAll('[data-goto-open-classes]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tab = 'open-classes';
        renderShell();
      });
    });
    container.querySelectorAll('[data-quick-exclusive]').forEach((btn) => {
      btn.addEventListener('click', () =>
        withBusyButton(
          btn,
          async () => {
            try {
              await apiRequest(`/api/teacher/classes/${encodeURIComponent(btn.dataset.quickExclusive)}/toggle`, {
                method: 'PATCH',
                body: { isOpenForExam: true, exclusive: true },
                auth: true,
              });
              invalidateClassCache();
              showToast('Đã chuyển lớp được phép vào thi!', 'success');
              await reloadFn();
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
          'Đang mở...'
        )
      );
    });

    container.querySelectorAll('[data-quick-toggle]').forEach((btn) => {
      btn.addEventListener('click', () =>
        withBusyButton(
          btn,
          async () => {
            try {
              await apiRequest(`/api/teacher/classes/${encodeURIComponent(btn.dataset.quickToggle)}/toggle`, {
                method: 'PATCH',
                body: {},
                auth: true,
              });
              invalidateClassCache();
              showToast('Đã cập nhật trạng thái lớp.', 'success');
              await reloadFn();
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
          'Đang lưu...'
        )
      );
    });
  }

  async function loadAndRenderExamsTab(container, { force = false } = {}) {
    const paintExamsView = () => {
      updateNavClassBadges();
      const classes = state.classes;
      const classMap = new Map(classes.map((c) => [c.id, c]));
      const openNames = classes.filter((c) => c.isOpenForExam).map((c) => c.name);
      const openStatusPill =
        classes.length === 0
          ? `<button type="button" class="btn btn-soft btn-sm" data-goto-open-classes>Mở lớp vào thi →</button>`
          : openNames.length > 0
          ? `<button type="button" class="btn btn-soft btn-sm" data-goto-open-classes title="Chuyển sang phân hệ Mở lớp vào thi">Đang mở (${openNames.length}): ${openNames.map(escapeHtml).join(', ')} →</button>`
          : `<button type="button" class="btn btn-exit btn-sm" data-goto-open-classes title="Chưa có lớp nào mở thi — bấm để mở lớp">Chưa mở lớp nào → Mở lớp</button>`;

      if (state.exams.length === 0) {
        container.innerHTML = `
          <section class="teacher-section teacher-section--ocean">
            <div class="teacher-section-head">
              <div class="toolbar-group">
                <h2 class="teacher-section-title">
                  <span class="section-zone-badge">Quản lý Đề thi</span>
                  <span>Danh sách Đề thi</span>
                </h2>
                ${openStatusPill}
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="refresh-exams-btn">Làm mới</button>
            </div>
            <div class="teacher-section-body empty-state">
              <p>Chưa có đề thi nào.</p>
              <div class="toolbar-group" style="justify-content:center;">
                <button type="button" class="btn btn-primary" id="empty-create-btn">+ Tạo đề thi đầu tiên</button>
                <button type="button" class="btn btn-soft" id="empty-upload-docx-btn">Upload đề từ Word (.docx)</button>
              </div>
            </div>
          </section>
        `;
        bindQuickClassBarEvents(container, () => loadAndRenderExamsTab(container, { force: true }));
        document.getElementById('refresh-exams-btn')?.addEventListener('click', () =>
          withBusyButton(
            document.getElementById('refresh-exams-btn'),
            async () => {
              invalidateExamCache();
              invalidateClassCache();
              await loadAndRenderExamsTab(container, { force: true });
            },
            'Đang tải...'
          )
        );
        document.getElementById('empty-create-btn')?.addEventListener('click', () => {
          state.editingExam = createBlankExam();
          renderShell();
        });
        document.getElementById('empty-upload-docx-btn')?.addEventListener('click', () => {
          openDocxImportModal((importedExam) => {
            state.editingExam = importedExam;
            renderShell();
          });
        });
        return;
      }

      container.innerHTML = `
        <section class="teacher-section teacher-section--ocean">
          <div class="teacher-section-head">
            <div class="toolbar-group">
              <h2 class="teacher-section-title">
                <span class="section-zone-badge">Đề thi</span>
                <span>Quản lý Danh sách Đề thi (${state.exams.length} đề)</span>
              </h2>
              ${openStatusPill}
            </div>
            <div class="toolbar-group">
              <button type="button" class="btn btn-secondary btn-sm" id="refresh-exams-btn">Làm mới</button>
              <button type="button" class="btn btn-soft btn-sm" id="inline-upload-docx-btn">Upload đề (.docx)</button>
              <button type="button" class="btn btn-primary btn-sm" id="inline-create-exam-btn">+ Tạo đề thi mới</button>
            </div>
          </div>
          <div class="teacher-section-body">
            <div class="exam-cards-list">
              ${state.exams
                .map((ex) => {
                  const accentColor = resolveThemeColor(ex.themeColor);
                  const scopeLabel =
                    ex.allowedClassMode === 'selected'
                      ? ex.allowedClassIds.length > 0
                        ? `Chỉ lớp: ${ex.allowedClassIds.map((cid) => classMap.get(cid)?.name || cid).join(', ')}`
                        : 'Chưa chọn lớp'
                      : 'Theo lớp đang mở';
                  const shuffleLabel =
                    ex.shuffleQuestions && ex.shuffleOptions
                      ? 'Xáo câu & đáp án'
                      : ex.shuffleQuestions
                      ? 'Xáo câu hỏi'
                      : ex.shuffleOptions
                      ? 'Xáo đáp án'
                      : 'Thứ tự cố định';

                  return `
                    <div class="card exam-manage-card ${ex.isActive ? '' : 'is-closed'}" style="${ex.isActive ? `border-left-color:${escapeHtml(accentColor)};` : ''}">
                      <div class="exam-manage-head">
                        <div>
                          <div style="font-size:17px;font-weight:700;margin-bottom:6px;">${escapeHtml(ex.title)}</div>
                          <div class="meta-chips">
                            <span class="chip primary">Mã: ${escapeHtml(ex.code)}</span>
                            ${
                              ex.isActive
                                ? '<span class="chip success">Đang mở</span>'
                                : '<span class="chip danger">Đã đóng</span>'
                            }
                            ${ex.subject ? `<span class="chip">${escapeHtml(ex.subject)}</span>` : ''}
                            <span class="chip">${ex.questionCount} câu • ${ex.totalPoints}đ</span>
                            <span class="chip">${ex.durationMinutes > 0 ? `${ex.durationMinutes} phút` : 'Không giới hạn giờ'}</span>
                            <span class="chip">${escapeHtml(scopeLabel)}</span>
                            <span class="chip">${shuffleLabel}</span>
                            ${
                              ex.allowMultipleAttempts
                                ? '<span class="chip info">Cho phép: Thi nhiều lần</span>'
                                : '<span class="chip warning">Giới hạn: Chỉ thi 1 lần</span>'
                            }
                          </div>
                        </div>
                        <div class="meta-chips">
                          <span class="chip info"><strong>${ex.submissionCount ?? 0}</strong>&nbsp;bài nộp</span>
                          ${
                            ex.avgScore10 !== null
                              ? `<span class="chip success">TB:&nbsp;<strong>${ex.avgScore10}</strong>/10</span>`
                              : ''
                          }
                        </div>
                      </div>
                      <div class="exam-manage-actions">
                        <div class="exam-action-zone">
                          <button type="button" class="btn btn-primary btn-sm" data-copy-link="${escapeHtml(ex.code)}">Copy link thi</button>
                          <button type="button" class="btn btn-soft btn-sm" data-view-subs="${escapeHtml(ex.id)}">Xem bài &amp; Thống kê</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-quick-xlsx="${escapeHtml(ex.id)}" data-exam-code="${escapeHtml(ex.code)}">Xuất Excel (.xlsx)</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-quick-stats-csv="${escapeHtml(ex.id)}" data-exam-code="${escapeHtml(ex.code)}">Thống kê (CSV)</button>
                        </div>
                        <div class="exam-action-zone exam-action-zone--manage">
                          <button type="button" class="btn btn-secondary btn-sm" data-edit-exam="${escapeHtml(ex.id)}">Sửa đề</button>
                          <button type="button" class="btn btn-sm ${
                            ex.allowMultipleAttempts ? 'btn-soft' : 'btn-secondary'
                          }" data-toggle-attempts="${escapeHtml(ex.id)}" data-cur-multi="${
                    ex.allowMultipleAttempts ? '1' : '0'
                  }" title="Chuyển chế độ học sinh thi 1 lần hoặc thi nhiều lần">${
                    ex.allowMultipleAttempts ? 'Đổi: Chỉ thi 1 lần' : 'Đổi: Thi nhiều lần'
                  }</button>
                          <button type="button" class="btn btn-sm ${ex.isActive ? 'btn-exit' : 'btn-soft'}" data-toggle-exam="${escapeHtml(ex.id)}">${
                    ex.isActive ? 'Đóng đề' : 'Mở đề'
                  }</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-dup-exam="${escapeHtml(ex.id)}">Nhân bản</button>
                          <button type="button" class="btn btn-danger btn-sm" data-del-exam="${escapeHtml(ex.id)}" data-del-title="${escapeHtml(ex.title)}">Xóa</button>
                        </div>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        </section>
      `;

      bindQuickClassBarEvents(container, () => loadAndRenderExamsTab(container, { force: true }));

      const refreshExamsBtn = document.getElementById('refresh-exams-btn');
      refreshExamsBtn?.addEventListener('click', () =>
        withBusyButton(
          refreshExamsBtn,
          async () => {
            invalidateExamCache();
            invalidateClassCache();
            await loadAndRenderExamsTab(container, { force: true });
          },
          'Đang tải...'
        )
      );

      document.getElementById('inline-create-exam-btn')?.addEventListener('click', () => {
        state.editingExam = createBlankExam();
        renderShell();
      });

      document.getElementById('inline-upload-docx-btn')?.addEventListener('click', () => {
        openDocxImportModal((importedExam) => {
          state.editingExam = importedExam;
          renderShell();
        });
      });

      container.querySelectorAll('[data-quick-xlsx]').forEach((btn) => {
        btn.addEventListener('click', () =>
          withBusyButton(
            btn,
            async () => {
              try {
                await downloadTeacherFile(
                  `/api/teacher/exams/${encodeURIComponent(btn.dataset.quickXlsx)}/export?format=xlsx`,
                  `KetQua_${btn.dataset.examCode}.xlsx`
                );
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang xuất...'
          )
        );
      });

      container.querySelectorAll('[data-quick-stats-csv]').forEach((btn) => {
        btn.addEventListener('click', () =>
          withBusyButton(
            btn,
            async () => {
              try {
                await downloadTeacherFile(
                  `/api/teacher/exams/${encodeURIComponent(btn.dataset.quickStatsCsv)}/export?format=stats-csv`,
                  `ThongKeDiem_${btn.dataset.examCode}.csv`
                );
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang xuất...'
          )
        );
      });

      container.querySelectorAll('[data-copy-link]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const baseUrl = window.location.href.split('#')[0].replace(/\/(index\.html)?$/, '');
          const url = `${baseUrl}/#/exam/${encodeURIComponent(btn.dataset.copyLink)}`;
          copyText(url);
        });
      });

      container.querySelectorAll('[data-view-subs]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedExamId = btn.dataset.viewSubs;
          state.selectedClass = '';
          state.tab = 'submissions';
          renderShell();
        });
      });

      container.querySelectorAll('[data-edit-exam]').forEach((btn) => {
        btn.addEventListener('click', () =>
          withBusyButton(
            btn,
            async () => {
              try {
                const detail = await apiRequest(`/api/teacher/exams/${encodeURIComponent(btn.dataset.editExam)}`, {
                  auth: true,
                });
                state.editingExam = { ...detail.exam, questions: detail.questions };
                renderShell();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang mở...'
          )
        );
      });

      container.querySelectorAll('[data-toggle-attempts]').forEach((btn) => {
        btn.addEventListener('click', () =>
          withBusyButton(
            btn,
            async () => {
              const nextMulti = btn.dataset.curMulti !== '1';
              try {
                await apiRequest(`/api/teacher/exams/${encodeURIComponent(btn.dataset.toggleAttempts)}/toggle`, {
                  method: 'PATCH',
                  body: { allowMultipleAttempts: nextMulti },
                  auth: true,
                });
                invalidateExamCache();
                showToast(
                  nextMulti
                    ? 'Đã chuyển sang chế độ: Cho phép học sinh làm nhiều lần!'
                    : 'Đã chuyển sang chế độ: Mỗi học sinh chỉ được làm 1 lần!',
                  'success'
                );
                await loadAndRenderExamsTab(container, { force: true });
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang lưu...'
          )
        );
      });

      container.querySelectorAll('[data-toggle-exam]').forEach((btn) => {
        btn.addEventListener('click', () =>
          withBusyButton(
            btn,
            async () => {
              try {
                await apiRequest(`/api/teacher/exams/${encodeURIComponent(btn.dataset.toggleExam)}/toggle`, {
                  method: 'PATCH',
                  body: {},
                  auth: true,
                });
                invalidateExamCache();
                showToast('Đã cập nhật trạng thái đề thi.', 'success');
                await loadAndRenderExamsTab(container, { force: true });
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang lưu...'
          )
        );
      });

      container.querySelectorAll('[data-dup-exam]').forEach((btn) => {
        btn.addEventListener('click', () =>
          withBusyButton(
            btn,
            async () => {
              try {
                const res = await apiRequest(`/api/teacher/exams/${encodeURIComponent(btn.dataset.dupExam)}/duplicate`, {
                  method: 'POST',
                  body: {},
                  auth: true,
                });
                invalidateExamCache();
                showToast(`Đã nhân bản thành mã đề ${res.code}`, 'success');
                await loadAndRenderExamsTab(container, { force: true });
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang nhân bản...'
          )
        );
      });

      container.querySelectorAll('[data-del-exam]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (btn.disabled) return;
          const ok = await confirmDialog(
            'Xóa đề thi?',
            `Xóa đề "${btn.dataset.delTitle}" sẽ xóa toàn bộ câu hỏi và bài làm đã lưu của đề này.`,
            'Xóa vĩnh viễn',
            true
          );
          if (!ok) return;
          await withBusyButton(
            btn,
            async () => {
              try {
                await apiRequest(`/api/teacher/exams/${encodeURIComponent(btn.dataset.delExam)}`, {
                  method: 'DELETE',
                  auth: true,
                });
                if (state.selectedExamId === btn.dataset.delExam) state.selectedExamId = '';
                invalidateExamCache();
                invalidateSubmissionsCache(btn.dataset.delExam);
                showToast('Đã xóa đề thi.', 'success');
                await loadAndRenderExamsTab(container, { force: true });
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang xóa...'
          );
        });
      });
    };

    const hasWarm = state.examsFetchedAt > 0 && state.classesFetchedAt > 0;
    if (!force && hasWarm) {
      paintExamsView();
      warmSubmissionsInBackground();
      const stale =
        Date.now() - state.examsFetchedAt >= TEACHER_CACHE_TTL_MS ||
        Date.now() - state.classesFetchedAt >= TEACHER_CACHE_TTL_MS;
      if (!stale) return;

      const prevSnap = JSON.stringify({ e: state.exams, c: state.classes });
      Promise.all([refreshExams(true), refreshClasses(true)])
        .then(() => {
          if (state.tab !== 'exams' || !container.isConnected) return;
          if (JSON.stringify({ e: state.exams, c: state.classes }) !== prevSnap) {
            paintExamsView();
          }
        })
        .catch(() => {});
      return;
    }

    if (!force && state.exams.length === 0 && state.classes.length === 0) {
      container.innerHTML = `<div class="card empty-state">Đang tải danh sách đề thi...</div>`;
    }
    try {
      await Promise.all([refreshExams(force), refreshClasses(force)]);
      if (state.tab === 'exams' && container.isConnected) {
        paintExamsView();
        warmSubmissionsInBackground();
      }
    } catch (err) {
      container.innerHTML = `<div class="card empty-state">${escapeHtml(err.message)}</div>`;
    }
  }

  async function loadAndRenderClassesTab(container, { force = false } = {}) {
    const syncClassSelectDropdown = () => {
      const sel = container.querySelector('#class-filter-select');
      const jumpBtn = container.querySelector('#classes-jump-subs-btn');
      if (!sel) return;
      const classes = state.classes || [];
      if (state.classFilterId && !classes.some((c) => c.id === state.classFilterId)) {
        state.classFilterId = '';
      }

      const cachedSubs = getCachedSubsEntry('')?.data?.submissions || [];
      const subCountByClass = new Map();
      for (const s of cachedSubs) {
        const cname = String(s.studentClass || '').trim();
        if (cname) subCountByClass.set(cname, (subCountByClass.get(cname) || 0) + 1);
      }

      sel.innerHTML = `
        <option value="">-- Tất cả các lớp (${classes.length} lớp) --</option>
        ${classes
          .map((c) => {
            const subCount = subCountByClass.get(c.name) || 0;
            const subLabel =
              subCount > 0
                ? ` • Đã nộp ${subCount} bài`
                : c.isOpenForExam
                ? ' • Đang mở thi'
                : '';
            return `<option value="${escapeHtml(c.id)}" ${
              state.classFilterId === c.id ? 'selected' : ''
            }>Lớp ${escapeHtml(c.name)} (Khối ${c.grade} • ${c.studentCount} HS${subLabel})</option>`;
          })
          .join('')}
      `;

      if (jumpBtn) {
        const selectedCls = classes.find((c) => c.id === state.classFilterId);
        if (selectedCls) {
          jumpBtn.disabled = false;
          jumpBtn.textContent = `Xem điểm Lớp ${selectedCls.name} →`;
        } else {
          jumpBtn.disabled = false;
          jumpBtn.textContent = 'Xem điểm tất cả lớp →';
        }
      }
    };

    const renderClassesDynamic = (listHost) => {
      if (!listHost) return;
      updateNavClassBadges();
      syncClassSelectDropdown();
      const classes = state.classes;
      const qLower = state.classSearchText.trim().toLowerCase();

      if (classes.length === 0) {
        listHost.innerHTML = `<div class="empty-state">Chưa có lớp nào. Hãy thêm lớp ở Khu vực 1 phía trên.</div>`;
        return;
      }

      const cachedSubs = getCachedSubsEntry('')?.data?.submissions || [];
      const subCountByClass = new Map();
      for (const s of cachedSubs) {
        const cname = String(s.studentClass || '').trim();
        if (cname) subCountByClass.set(cname, (subCountByClass.get(cname) || 0) + 1);
      }

      const classPillsHtml = `
        <div class="class-filter-pills" style="margin-bottom:14px;">
          <button type="button" class="filter-pill-btn ${!state.classFilterId ? 'active' : ''}" data-cls-pill="">
            Tất cả lớp (${classes.length})
          </button>
          ${classes
            .map(
              (c) => `
              <button type="button" class="filter-pill-btn ${state.classFilterId === c.id ? 'active' : ''}" data-cls-pill="${escapeHtml(c.id)}">
                Lớp ${escapeHtml(c.name)} (${c.studentCount})
              </button>
            `
            )
            .join('')}
        </div>
      `;

      const cards = [];
      for (const cls of classes) {
        if (state.classFilterId && cls.id !== state.classFilterId) continue;
        const allStudents = cls.students || [];
        const matchedStudents = qLower
          ? allStudents.filter((s) => {
              const hay = `${s.fullName || ''} ${s.studentCode || ''} ${cls.name || ''}`.toLowerCase();
              return hay.includes(qLower);
            })
          : allStudents;

        if (qLower && matchedStudents.length === 0 && !cls.name.toLowerCase().includes(qLower)) {
          continue;
        }

        const clsSubCount = subCountByClass.get(cls.name) || 0;
        cards.push(`
          <div class="card" style="border-left:5px solid ${cls.isOpenForExam ? 'var(--theme-color)' : '#94a3b8'};">
            <div class="toolbar" style="margin-bottom:12px;">
              <div class="toolbar-group">
                <h3 style="margin:0;">Lớp ${escapeHtml(cls.name)}</h3>
                <span class="chip">Khối ${cls.grade}</span>
                <span class="chip">${qLower ? `${matchedStudents.length}/${cls.studentCount}` : cls.studentCount} HS</span>
                ${
                  clsSubCount > 0
                    ? `<span class="chip info">${clsSubCount} bài đã nộp</span>`
                    : ''
                }
                ${
                  cls.isOpenForExam
                    ? '<span class="chip success">Đang mở</span>'
                    : '<span class="chip">Đang khóa</span>'
                }
              </div>
              <div class="toolbar-group">
                <button type="button" class="btn btn-soft btn-sm" data-view-class-subs="${escapeHtml(cls.name)}">Xem điểm Lớp ${escapeHtml(cls.name)}</button>
                <button type="button" class="btn btn-primary btn-sm" data-add-students="${escapeHtml(cls.id)}" data-cls-name="${escapeHtml(cls.name)}">+ Thêm / Dán HS</button>
                <button type="button" class="btn btn-soft btn-sm" data-quick-exclusive="${escapeHtml(cls.id)}">Chỉ mở lớp này</button>
                <button type="button" class="btn btn-sm ${cls.isOpenForExam ? 'btn-exit' : 'btn-secondary'}" data-quick-toggle="${escapeHtml(cls.id)}">${cls.isOpenForExam ? 'Khóa' : 'Mở thêm'}</button>
                <button type="button" class="btn btn-secondary btn-sm" data-edit-class="${escapeHtml(cls.id)}" data-cls-name="${escapeHtml(cls.name)}" data-cls-grade="${cls.grade}">Sửa lớp</button>
                <button type="button" class="btn btn-danger btn-sm" data-del-class="${escapeHtml(cls.id)}" data-cls-name="${escapeHtml(cls.name)}">Xóa lớp</button>
              </div>
            </div>

            ${
              allStudents.length === 0
                ? `<div class="muted">Lớp chưa có học sinh. Bấm <strong>+ Thêm / Dán HS</strong> để nhập danh sách.</div>`
                : matchedStudents.length === 0
                ? `<div class="muted">Không tìm thấy học sinh phù hợp "${escapeHtml(state.classSearchText)}".</div>`
                : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th style="width:60px;">STT</th>
                        <th>Họ và tên học sinh</th>
                        <th style="width:160px;">SBD / Mã HS</th>
                        <th style="width:180px;">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${matchedStudents
                        .map(
                          (s, idx) => `
                          <tr>
                            <td>${idx + 1}</td>
                            <td><strong>${escapeHtml(s.fullName)}</strong></td>
                            <td>${s.studentCode ? escapeHtml(s.studentCode) : '<span class="muted">—</span>'}</td>
                            <td>
                              <div class="toolbar-group">
                                <button type="button" class="btn btn-secondary btn-sm" data-edit-stu="${escapeHtml(s.id)}" data-stu-name="${escapeHtml(s.fullName)}" data-stu-code="${escapeHtml(s.studentCode || '')}">Sửa</button>
                                <button type="button" class="btn btn-danger btn-sm" data-del-stu="${escapeHtml(s.id)}" data-del-stu-name="${escapeHtml(s.fullName)}">Xóa</button>
                              </div>
                            </td>
                          </tr>
                        `
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              `
            }
          </div>
        `);
      }

      listHost.innerHTML =
        classPillsHtml +
        (cards.length > 0
          ? `<div class="exam-cards-list">${cards.join('')}</div>`
          : `<div class="empty-state">Không tìm thấy học sinh nào khớp "${escapeHtml(state.classSearchText)}".</div>`);

      bindQuickClassBarEvents(listHost, () => loadAndRenderClassesTab(container, { force: true }));

      listHost.querySelectorAll('[data-view-class-subs]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedExamId = '';
          state.draftExamId = '';
          state.selectedClass = btn.dataset.viewClassSubs;
          state.draftClass = btn.dataset.viewClassSubs;
          state.tab = 'submissions';
          renderShell();
        });
      });

      listHost.querySelectorAll('[data-cls-pill]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.classFilterId = btn.dataset.clsPill;
          renderClassesDynamic(listHost);
        });
      });

      listHost.querySelectorAll('[data-edit-class]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openEditClassModal(
            btn.dataset.editClass,
            btn.dataset.clsName,
            Number(btn.dataset.clsGrade || 4),
            () => {
              invalidateClassCache();
              loadAndRenderClassesTab(container, { force: true });
            }
          );
        });
      });

      listHost.querySelectorAll('[data-add-students]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openAddStudentsModal(btn.dataset.addStudents, btn.dataset.clsName, () => {
            invalidateClassCache();
            loadAndRenderClassesTab(container, { force: true });
          });
        });
      });

      listHost.querySelectorAll('[data-del-class]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (btn.disabled) return;
          const ok = await confirmDialog(
            `Xóa Lớp ${btn.dataset.clsName}?`,
            `Xóa Lớp ${btn.dataset.clsName} sẽ xóa danh sách học sinh trong lớp này (các bài thi đã nộp trước đây vẫn được giữ lại).`,
            'Xóa lớp',
            true
          );
          if (!ok) return;
          await withBusyButton(
            btn,
            async () => {
              try {
                await apiRequest(`/api/teacher/classes/${encodeURIComponent(btn.dataset.delClass)}`, {
                  method: 'DELETE',
                  auth: true,
                });
                invalidateClassCache();
                showToast(`Đã xóa Lớp ${btn.dataset.clsName}.`, 'success');
                await loadAndRenderClassesTab(container, { force: true });
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang xóa...'
          );
        });
      });

      listHost.querySelectorAll('[data-edit-stu]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openEditStudentModal(
            btn.dataset.editStu,
            btn.dataset.stuName,
            btn.dataset.stuCode,
            () => {
              invalidateClassCache();
              loadAndRenderClassesTab(container, { force: true });
            }
          );
        });
      });

      listHost.querySelectorAll('[data-del-stu]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (btn.disabled) return;
          const stuLabel = btn.dataset.delStuName || btn.dataset.stuName || '';
          const ok = await confirmDialog(
            'Xóa học sinh?',
            `Xóa học sinh "${stuLabel}" khỏi danh sách lớp?`,
            'Xóa',
            true
          );
          if (!ok) return;
          await withBusyButton(
            btn,
            async () => {
              try {
                await apiRequest(`/api/teacher/students/${encodeURIComponent(btn.dataset.delStu)}`, {
                  method: 'DELETE',
                  auth: true,
                });
                invalidateClassCache();
                showToast('Đã xóa học sinh.', 'success');
                await loadAndRenderClassesTab(container, { force: true });
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang xóa...'
          );
        });
      });
    };

    const paintClassesScaffold = () => {
      container.innerHTML = `
        <section class="teacher-section">
          <div class="teacher-section-head">
            <h2 class="teacher-section-title">
              <span class="section-zone-badge">Khu vực 1</span>
              <span>Thêm Lớp học mới (Khối 1 – Khối 5)</span>
            </h2>
            <button type="button" class="btn btn-secondary btn-sm" id="refresh-classes-btn">Làm mới</button>
          </div>
          <div class="teacher-section-body">
            <form id="create-class-form" class="toolbar">
              <div class="toolbar-group" style="flex:1;">
                <input id="new-class-name" class="input" style="max-width:240px;" placeholder="Tên lớp (VD: 1A, 2A, 3A, 4B...)" required maxlength="40" />
                <select id="new-class-grade" class="select" style="max-width:140px;">
                  <option value="1">Khối 1</option>
                  <option value="2">Khối 2</option>
                  <option value="3">Khối 3</option>
                  <option value="4" selected>Khối 4</option>
                  <option value="5">Khối 5</option>
                </select>
                <label class="switch-row">
                  <input type="checkbox" id="new-class-open" />
                  <span>Mở cho vào thi ngay</span>
                </label>
              </div>
              <button type="submit" class="btn btn-primary" id="create-class-submit-btn">+ Thêm Lớp</button>
            </form>
          </div>
        </section>

        <section class="teacher-section teacher-section--indigo">
          <div class="teacher-section-head">
            <h2 class="teacher-section-title">
              <span class="section-zone-badge">Khu vực 2</span>
              <span>Danh sách Lớp &amp; Học sinh</span>
            </h2>
            <div class="toolbar-group">
              <button type="button" class="btn btn-soft btn-sm" id="classes-goto-open-btn">Mở lớp vào thi →</button>
            </div>
          </div>
          <div class="submissions-filter-panel">
            <div class="submissions-filter-row">
              <div class="submissions-filter-field" style="max-width:340px;">
                <label for="class-filter-select">Chọn Lớp (hiện lớp cần theo dõi / xem điểm)</label>
                <select id="class-filter-select" class="select"></select>
              </div>
              <div class="submissions-filter-field">
                <label for="class-stu-search">Tìm nhanh học sinh, SBD, tên lớp</label>
                <input id="class-stu-search" class="input" placeholder="Tìm nhanh tên HS, SBD, lớp..." value="${escapeHtml(state.classSearchText)}" />
              </div>
              <div class="submissions-filter-actions">
                <button type="button" class="btn btn-primary btn-sm" id="classes-jump-subs-btn">Xem điểm Lớp →</button>
              </div>
            </div>
          </div>
          <div class="teacher-section-body" id="classes-list-host"></div>
        </section>
      `;

      const listHost = container.querySelector('#classes-list-host');
      renderClassesDynamic(listHost);

      if (!getCachedSubsEntry('')) {
        fetchSubmissionsForExam('', false)
          .then(() => {
            if (state.tab === 'classes' && container.isConnected) {
              renderClassesDynamic(listHost);
            }
          })
          .catch(() => {});
      }

      container.querySelector('#class-filter-select')?.addEventListener('change', (e) => {
        state.classFilterId = e.target.value;
        renderClassesDynamic(listHost);
      });

      container.querySelector('#classes-jump-subs-btn')?.addEventListener('click', () => {
        const selectedCls = (state.classes || []).find((c) => c.id === state.classFilterId);
        state.selectedExamId = '';
        state.draftExamId = '';
        state.selectedClass = selectedCls ? selectedCls.name : '';
        state.draftClass = selectedCls ? selectedCls.name : '';
        state.tab = 'submissions';
        renderShell();
      });

      container.querySelector('#classes-goto-open-btn')?.addEventListener('click', () => {
        state.tab = 'open-classes';
        renderShell();
      });

      document.getElementById('class-stu-search').addEventListener('input', (e) => {
        state.classSearchText = e.target.value;
        renderClassesDynamic(listHost);
      });

      const refreshClsBtn = document.getElementById('refresh-classes-btn');
      refreshClsBtn.addEventListener('click', () =>
        withBusyButton(
          refreshClsBtn,
          async () => {
            invalidateClassCache();
            await loadAndRenderClassesTab(container, { force: true });
          },
          'Đang tải...'
        )
      );

      const createClsForm = document.getElementById('create-class-form');
      const createClsBtn = document.getElementById('create-class-submit-btn');
      createClsForm.addEventListener('submit', (e) => {
        e.preventDefault();
        withBusyButton(
          createClsBtn,
          async () => {
            const name = document.getElementById('new-class-name').value.trim();
            const grade = Number(document.getElementById('new-class-grade').value);
            const isOpenForExam = document.getElementById('new-class-open').checked;
            try {
              await apiRequest('/api/teacher/classes', {
                method: 'POST',
                body: { name, grade, isOpenForExam },
                auth: true,
              });
              invalidateClassCache();
              showToast(`Đã tạo Lớp ${name}!`, 'success');
              await loadAndRenderClassesTab(container, { force: true });
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
          'Đang tạo...'
        );
      });
    };

    if (!force && state.classesFetchedAt > 0) {
      paintClassesScaffold();
      if (Date.now() - state.classesFetchedAt < TEACHER_CACHE_TTL_MS) return;

      const prevSnap = JSON.stringify(state.classes);
      refreshClasses(true)
        .then(() => {
          if (state.tab !== 'classes' || !container.isConnected) return;
          if (JSON.stringify(state.classes) !== prevSnap) {
            const listHost = container.querySelector('#classes-list-host');
            if (listHost) renderClassesDynamic(listHost);
          }
        })
        .catch(() => {});
      return;
    }

    if (!force && state.classes.length === 0) {
      container.innerHTML = `<div class="card empty-state">Đang tải danh sách Lớp &amp; Học sinh...</div>`;
    }
    try {
      await refreshClasses(force);
      if (state.tab === 'classes' && container.isConnected) {
        paintClassesScaffold();
      }
    } catch (err) {
      container.innerHTML = `<div class="card empty-state">${escapeHtml(err.message)}</div>`;
    }
  }

  function openEditClassModal(classId, currentName, currentGrade, onSaved) {
    openModal({
      title: `Sửa thông tin Lớp ${currentName}`,
      small: true,
      bodyHtml: `
        <form id="edit-cls-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="field">
            <label>Tên lớp <span class="req">*</span></label>
            <input id="edit-cls-name" class="input" value="${escapeHtml(currentName)}" required maxlength="40" />
          </div>
          <div class="field">
            <label>Khối</label>
            <select id="edit-cls-grade" class="select">
              <option value="1" ${currentGrade === 1 ? 'selected' : ''}>Khối 1</option>
              <option value="2" ${currentGrade === 2 ? 'selected' : ''}>Khối 2</option>
              <option value="3" ${currentGrade === 3 ? 'selected' : ''}>Khối 3</option>
              <option value="4" ${currentGrade === 4 ? 'selected' : ''}>Khối 4</option>
              <option value="5" ${currentGrade === 5 ? 'selected' : ''}>Khối 5</option>
            </select>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="btn btn-exit" data-modal-close>Hủy</button>
            <button type="submit" class="btn btn-primary" id="edit-cls-save-btn">Lưu thay đổi</button>
          </div>
        </form>
      `,
      onMount(dialog) {
        const saveBtn = dialog.querySelector('#edit-cls-save-btn');
        dialog.querySelector('#edit-cls-form').addEventListener('submit', (e) => {
          e.preventDefault();
          withBusyButton(
            saveBtn,
            async () => {
              const name = dialog.querySelector('#edit-cls-name').value.trim();
              const grade = Number(dialog.querySelector('#edit-cls-grade').value);
              try {
                await apiRequest(`/api/teacher/classes/${encodeURIComponent(classId)}`, {
                  method: 'PUT',
                  body: { name, grade },
                  auth: true,
                });
                closeModal();
                showToast('Đã cập nhật lớp học.', 'success');
                onSaved();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang lưu...'
          );
        });
      },
    });
  }

  function openAddStudentsModal(classId, className, onAdded) {
    openModal({
      title: `Thêm học sinh vào Lớp ${className}`,
      bodyHtml: `
        <form id="bulk-stu-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="field">
            <label>Danh sách học sinh (mỗi dòng 1 em — dán từ Excel):</label>
            <textarea id="bulk-stu-text" class="textarea" rows="8" placeholder="Nguyễn Minh Anh
Lê Gia Bảo
HS003, Trần Thảo Vy" required></textarea>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="btn btn-exit" data-modal-close>Hủy</button>
            <button type="submit" class="btn btn-primary" id="bulk-stu-save-btn">Lưu vào Lớp ${escapeHtml(className)}</button>
          </div>
        </form>
      `,
      onMount(dialog) {
        dialog.querySelector('#bulk-stu-text').focus();
        const saveBtn = dialog.querySelector('#bulk-stu-save-btn');
        dialog.querySelector('#bulk-stu-form').addEventListener('submit', (e) => {
          e.preventDefault();
          withBusyButton(
            saveBtn,
            async () => {
              const text = dialog.querySelector('#bulk-stu-text').value;
              try {
                const res = await apiRequest(
                  `/api/teacher/classes/${encodeURIComponent(classId)}/students`,
                  {
                    method: 'POST',
                    body: { text },
                    auth: true,
                  }
                );
                closeModal();
                showToast(`Đã thêm ${res.addedCount} học sinh vào Lớp ${className}!`, 'success');
                onAdded();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang thêm...'
          );
        });
      },
    });
  }

  function openEditStudentModal(studentId, currentName, currentCode, onSaved) {
    openModal({
      title: 'Cập nhật thông tin học sinh',
      small: true,
      bodyHtml: `
        <form id="edit-stu-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="field">
            <label>Họ và tên <span class="req">*</span></label>
            <input id="edit-stu-name" class="input" value="${escapeHtml(currentName)}" required maxlength="120" />
          </div>
          <div class="field">
            <label>SBD / Mã học sinh</label>
            <input id="edit-stu-code" class="input" value="${escapeHtml(currentCode)}" maxlength="60" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="btn btn-exit" data-modal-close>Hủy</button>
            <button type="submit" class="btn btn-primary" id="edit-stu-save-btn">Lưu thay đổi</button>
          </div>
        </form>
      `,
      onMount(dialog) {
        const saveBtn = dialog.querySelector('#edit-stu-save-btn');
        dialog.querySelector('#edit-stu-form').addEventListener('submit', (e) => {
          e.preventDefault();
          withBusyButton(
            saveBtn,
            async () => {
              const fullName = dialog.querySelector('#edit-stu-name').value.trim();
              const studentCode = dialog.querySelector('#edit-stu-code').value.trim();
              try {
                await apiRequest(`/api/teacher/students/${encodeURIComponent(studentId)}`, {
                  method: 'PUT',
                  body: { fullName, studentCode },
                  auth: true,
                });
                closeModal();
                showToast('Đã cập nhật học sinh.', 'success');
                onSaved();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang lưu...'
          );
        });
      },
    });
  }

  async function loadAndRenderSubmissionsTab(container, { force = false } = {}) {
    const getBestBaseData = () => {
      const scopedEntry = getCachedSubsEntry(state.selectedExamId);
      if (scopedEntry) return scopedEntry.data;
      if (state.selectedExamId) {
        const allEntry = getCachedSubsEntry('');
        if (allEntry) {
          const filteredByExam = (allEntry.data.submissions || []).filter(
            (r) => String(r.examId) === String(state.selectedExamId)
          );
          const clsSet = new Set();
          filteredByExam.forEach((r) => {
            if (r.studentClass) clsSet.add(r.studentClass);
          });
          return {
            submissions: filteredByExam,
            classes: Array.from(clsSet).sort((a, b) => a.localeCompare(b, 'vi')),
            stats: computeLocalSubmissionStats(filteredByExam),
            questionStats: [],
          };
        }
      }
      return null;
    };

    const refreshQuestionStatsForClass = async () => {
      if (!state.selectedExamId || !state.selectedClass) return;
      const scopeKey = `${state.selectedExamId}::${state.selectedClass}`;
      if (state.qStatsByScope[scopeKey]) return;
      try {
        const qParams = new URLSearchParams({
          examId: state.selectedExamId,
          class: state.selectedClass,
          sort: state.sortMode,
        });
        const res = await apiRequest(`/api/teacher/submissions?${qParams.toString()}`, { auth: true });
        state.qStatsByScope[scopeKey] = res.questionStats || [];
        if (state.tab === 'submissions' && container.isConnected && !state.searchText) {
          renderDynamicArea();
        }
      } catch {
        // Ignore non-critical background questionStats refresh
      }
    };

    const renderExportControls = () => {
      const exportHost = container.querySelector('#subs-export-host');
      if (!exportHost) return;
      const selectedExamObj = state.exams.find((e) => e.id === state.selectedExamId);
      const classTargetText = state.selectedClass ? `Lớp ${state.selectedClass}` : 'Tất cả lớp';

      if (!selectedExamObj) {
        const allFilteredCount = filterAndSortSubmissionsLocal(getBestBaseData()?.submissions || [], {
          examId: state.selectedExamId,
          className: state.selectedClass,
          searchText: state.searchText,
          sortMode: state.sortMode,
        }).length;
        const quickPickHtml = state.exams.length > 0
          ? `<span class="export-bar-label">Chọn đề để xuất file:</span>` +
            state.exams
              .map(
                (ex) =>
                  `<button type="button" class="btn btn-soft btn-sm" data-pick-export-exam="${escapeHtml(ex.id)}">[${escapeHtml(ex.code)}] ${escapeHtml(ex.title)}</button>`
              )
              .join('')
          : `<span class="muted">Chưa có đề thi nào.</span>`;
        const bulkDelBtn = allFilteredCount > 0
          ? `<button type="button" class="btn btn-danger btn-sm" id="bulk-delete-subs-btn" style="margin-left:auto;">Xóa DS bài làm (${allFilteredCount})</button>`
          : '';
        exportHost.innerHTML = `${quickPickHtml}${bulkDelBtn}`;
        exportHost.querySelectorAll('[data-pick-export-exam]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const pickedId = btn.dataset.pickExportExam;
            state.draftExamId = pickedId;
            state.draftClass = '';
            const exSel = container.querySelector('#filter-exam');
            const clsSel = container.querySelector('#filter-class');
            if (exSel) exSel.value = pickedId;
            if (clsSel) clsSel.value = '';
            await applySubmissionFilters(btn);
          });
        });
        exportHost.querySelector('#bulk-delete-subs-btn')?.addEventListener('click', (ev) => {
          handleBulkDeleteFilteredSubmissions(null, ev.currentTarget);
        });
        return;
      }

      const scopedFilteredCount = filterAndSortSubmissionsLocal(getBestBaseData()?.submissions || [], {
        examId: state.selectedExamId,
        className: state.selectedClass,
        searchText: state.searchText,
        sortMode: state.sortMode,
      }).length;

      exportHost.innerHTML = `
        <span class="export-bar-label">Xuất ${escapeHtml(classTargetText)}:</span>
        <button type="button" class="btn btn-primary btn-sm" id="export-xlsx-btn">Xuất Excel (.xlsx)</button>
        <button type="button" class="btn btn-soft btn-sm" id="export-stats-csv-btn">Thống kê STT (CSV)</button>
        <button type="button" class="btn btn-soft btn-sm" id="export-stats-html-btn">In Thống kê STT (HTML)</button>
        <button type="button" class="btn btn-secondary btn-sm" id="export-csv-btn">Bảng điểm đã nộp (CSV)</button>
        <button type="button" class="btn btn-soft btn-sm" id="export-html-btn">Toàn bộ bài làm (HTML)</button>
        <button type="button" class="btn btn-secondary btn-sm" id="export-detail-csv-btn">Chi tiết từng câu (CSV)</button>
        <button type="button" class="btn btn-secondary btn-sm" id="export-json-btn">JSON</button>
        ${
          scopedFilteredCount > 0
            ? `<button type="button" class="btn btn-danger btn-sm" id="bulk-delete-subs-btn" style="margin-left:auto;">Xóa DS bài làm (${scopedFilteredCount})</button>`
            : ''
        }
      `;

      const buildExportUrl = (format, clsName) => {
        const q = new URLSearchParams({ format });
        if (clsName) q.set('class', clsName);
        return `/api/teacher/exams/${encodeURIComponent(selectedExamObj.id)}/export?${q.toString()}`;
      };

      const cls = state.selectedClass;
      const slug = cls ? `Lop_${cls}_` : '';
      const bindDownloadBtn = (selector, format, filename) => {
        const btn = exportHost.querySelector(selector);
        btn?.addEventListener('click', () =>
          withBusyButton(
            btn,
            async () => {
              try {
                await downloadTeacherFile(buildExportUrl(format, cls), filename);
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang xuất...'
          )
        );
      };

      exportHost.querySelector('#bulk-delete-subs-btn')?.addEventListener('click', (ev) => {
        handleBulkDeleteFilteredSubmissions(null, ev.currentTarget);
      });
      bindDownloadBtn('#export-xlsx-btn', 'xlsx', `KetQua_${slug}${selectedExamObj.code}.xlsx`);
      bindDownloadBtn('#export-stats-csv-btn', 'stats-csv', `ThongKeDiem_${slug}${selectedExamObj.code}.csv`);
      bindDownloadBtn('#export-stats-html-btn', 'stats-html', `ThongKeDiem_${slug}${selectedExamObj.code}.html`);
      bindDownloadBtn('#export-csv-btn', 'csv', `BangDiem_${slug}${selectedExamObj.code}.csv`);
      bindDownloadBtn('#export-html-btn', 'html', `ToanBoBaiLam_${slug}${selectedExamObj.code}.html`);
      bindDownloadBtn('#export-detail-csv-btn', 'detail-csv', `ChiTietBaiLam_${slug}${selectedExamObj.code}.csv`);
      bindDownloadBtn('#export-json-btn', 'json', `BaiLam_${slug}${selectedExamObj.code}.json`);
    };

    const syncClassSelectOptions = (classes, preferredValue = state.draftClass) => {
      const sel = container.querySelector('#filter-class');
      if (!sel) return;
      const list = classes || [];
      const hasVal = preferredValue && list.includes(preferredValue);
      sel.innerHTML = `
        <option value="">Tất cả lớp</option>
        ${list
          .map(
            (cls) =>
              `<option value="${escapeHtml(cls)}" ${hasVal && preferredValue === cls ? 'selected' : ''}>Lớp ${escapeHtml(cls)}</option>`
          )
          .join('')}
      `;
      if (!hasVal && preferredValue) {
        state.draftClass = '';
      }
    };

    const syncFilterStatusHint = () => {
      const hint = container.querySelector('#filter-status-hint');
      if (!hint) return;
      const dirty =
        state.draftExamId !== state.selectedExamId ||
        state.draftClass !== state.selectedClass ||
        state.draftSortMode !== state.sortMode ||
        state.draftSearchText.trim() !== state.searchText.trim();

      if (dirty) {
        hint.innerHTML = `<span class="chip warning">Đã chọn điều kiện lọc mới — bấm nút <strong>Lọc</strong> để cập nhật bảng điểm</span>`;
        return;
      }

      const activeParts = [];
      if (state.selectedExamId) {
        const ex = state.exams.find((e) => e.id === state.selectedExamId);
        activeParts.push(`Đề: ${ex ? ex.code : state.selectedExamId}`);
      } else {
        activeParts.push('Tất cả đề');
      }
      activeParts.push(state.selectedClass ? `Lớp ${state.selectedClass}` : 'Tất cả lớp');
      if (state.searchText.trim()) activeParts.push(`Từ khóa: "${state.searchText.trim()}"`);
      hint.innerHTML = `<span class="muted">Đang hiển thị: <strong>${activeParts.map(escapeHtml).join(' • ')}</strong></span>`;
    };

    const applySubmissionFilters = async (triggerBtn = null) => {
      const nextExamId = state.draftExamId;
      const nextClass = state.draftClass;
      const nextSortMode = state.draftSortMode;
      const nextSearch = state.draftSearchText;
      const examChanged = nextExamId !== state.selectedExamId;

      state.selectedExamId = nextExamId;
      state.selectedClass = nextClass;
      state.sortMode = nextSortMode;
      state.searchText = nextSearch;

      if (!examChanged) {
        renderExportControls();
        renderDynamicArea();
        syncFilterStatusHint();
        if (state.selectedExamId && state.selectedClass) {
          refreshQuestionStatsForClass();
        }
        return;
      }

      await withBusyButton(
        triggerBtn,
        async () => {
          if (getBestBaseData()) {
            syncClassSelectOptions(getBestBaseData().classes, state.draftClass);
            renderExportControls();
            renderDynamicArea();
            syncFilterStatusHint();
          }
          try {
            await fetchSubmissionsForExam(state.selectedExamId, false);
            if (state.tab === 'submissions' && container.isConnected) {
              syncClassSelectOptions(getBestBaseData()?.classes || [], state.draftClass);
              renderExportControls();
              renderDynamicArea();
              syncFilterStatusHint();
              if (state.selectedExamId && state.selectedClass) {
                refreshQuestionStatsForClass();
              }
            }
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
        'Đang lọc...'
      );
    };

    const handleBulkDeleteFilteredSubmissions = async (targetClassOverride = null, triggerBtn = null) => {
      if (triggerBtn?.disabled) return;
      const baseData = getBestBaseData();
      if (!baseData) return;
      const list = filterAndSortSubmissionsLocal(baseData.submissions || [], {
        examId: state.selectedExamId,
        className: targetClassOverride !== null ? targetClassOverride : state.selectedClass,
        searchText: state.searchText,
        sortMode: state.sortMode,
        sttLookup: buildSttLookupFromClasses(state.classes),
      });
      if (list.length === 0) {
        showToast('Không có bài làm nào để xóa.', 'info');
        return;
      }
      const clsDesc =
        targetClassOverride !== null
          ? `Lớp ${targetClassOverride}`
          : state.selectedClass
          ? `Lớp ${state.selectedClass}`
          : 'danh sách đang lọc';
      const ok = await confirmDialog(
        `Xóa ${list.length} bài làm (${clsDesc})?`,
        `Toàn bộ ${list.length} điểm và bài làm trong ${clsDesc} sẽ bị xóa vĩnh viễn và mở khóa để các học sinh này có thể làm lại.`,
        `Xóa ${list.length} bài làm`,
        true
      );
      if (!ok) return;
      await withBusyButton(
        triggerBtn,
        async () => {
          try {
            const res = await apiRequest('/api/teacher/submissions/bulk-delete', {
              method: 'POST',
              body: { ids: list.map((s) => s.id) },
              auth: true,
            });
            invalidateExamCache();
            invalidateSubmissionsCache();
            showToast(`Đã xóa ${res.deletedCount} bài làm.`, 'success');
            await loadAndRenderSubmissionsTab(container, { force: true });
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
        'Đang xóa...'
      );
    };

    const renderDynamicArea = () => {
      const statsHost = container.querySelector('#subs-stats-host');
      const tableHost = container.querySelector('#subs-table-host');
      const countBadge = container.querySelector('#subs-count-badge');
      if (!statsHost || !tableHost) return;
      const baseData = getBestBaseData();
      if (!baseData) return;

      const selectedExamObj = state.exams.find((e) => e.id === state.selectedExamId);
      const classTargetText = state.selectedClass ? `Lớp ${state.selectedClass}` : 'Tất cả lớp';
      const sttLookup = buildSttLookupFromClasses(state.classes);
      const submissions = filterAndSortSubmissionsLocal(baseData.submissions || [], {
        examId: state.selectedExamId,
        className: state.selectedClass,
        searchText: state.searchText,
        sortMode: state.sortMode,
        sttLookup,
      });
      const stats = computeLocalSubmissionStats(submissions);
      if (countBadge) {
        countBadge.textContent = `${submissions.length} bài`;
      }

      let questionStats = [];
      if (state.selectedExamId && !state.searchText && submissions.length > 0) {
        const scopeKey = `${state.selectedExamId}::${state.selectedClass}`;
        if (state.qStatsByScope[scopeKey]) {
          questionStats = state.qStatsByScope[scopeKey];
        } else if (!state.selectedClass) {
          questionStats = baseData.questionStats || [];
        }
      }

      const renderSubmissionRows = () => {
        if (submissions.length === 0) {
          return `<div class="empty-state">Chưa có bài làm nào phù hợp bộ lọc.</div>`;
        }

        // Compute chronological attempt numbers (Lần 1, Lần 2...) per (examId, studentId/Name)
        const attemptMetaById = new Map();
        const groupedAttempts = new Map();
        for (const row of baseData.submissions || []) {
          const gk = `${row.examId || ''}::${row.studentId || `${row.studentClass}__${row.studentName}`}`;
          if (!groupedAttempts.has(gk)) groupedAttempts.set(gk, []);
          groupedAttempts.get(gk).push(row);
        }
        for (const list of groupedAttempts.values()) {
          if (list.length > 1) {
            const ordered = [...list].sort((a, b) =>
              String(a.submittedAt || '').localeCompare(String(b.submittedAt || ''))
            );
            ordered.forEach((item, idx) => {
              attemptMetaById.set(item.id, { attemptNo: idx + 1, totalAttempts: ordered.length });
            });
          }
        }

        const rowsHtml = [];
        let lastClassGroup = null;

        for (const s of submissions) {
          const clsLabel = s.studentClass || 'Chưa phân lớp';
          const stuStt =
            s.studentOrder ?? (s.studentId && sttLookup.get(String(s.studentId))) ?? null;
          if (state.sortMode !== 'time' && clsLabel !== lastClassGroup) {
            lastClassGroup = clsLabel;
            const groupCount = submissions.filter(
              (x) => (x.studentClass || 'Chưa phân lớp') === clsLabel
            ).length;
            const groupExamId = selectedExamObj ? selectedExamObj.id : s.examId;
            const groupExamCode = selectedExamObj ? selectedExamObj.code : s.examCode;
            rowsHtml.push(`
              <tr class="class-group-header">
                <td colspan="9">
                  <div class="toolbar">
                    <span>Lớp ${escapeHtml(clsLabel)} — ${groupCount} bài làm</span>
                    ${
                      s.studentClass
                        ? `
                        <div class="toolbar-group">
                          <button type="button" class="btn btn-primary btn-sm" data-cls-xlsx="${escapeHtml(groupExamId)}:${escapeHtml(groupExamCode)}:${escapeHtml(s.studentClass)}">Xuất Excel Lớp ${escapeHtml(s.studentClass)} (.xlsx)</button>
                          <button type="button" class="btn btn-soft btn-sm" data-cls-stats-csv="${escapeHtml(groupExamId)}:${escapeHtml(groupExamCode)}:${escapeHtml(s.studentClass)}">Thống kê STT (CSV)</button>
                          <button type="button" class="btn btn-soft btn-sm" data-cls-stats-html="${escapeHtml(groupExamId)}:${escapeHtml(groupExamCode)}:${escapeHtml(s.studentClass)}">In STT (HTML)</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-cls-csv="${escapeHtml(groupExamId)}:${escapeHtml(groupExamCode)}:${escapeHtml(s.studentClass)}">Bảng điểm (CSV)</button>
                          <button type="button" class="btn btn-soft btn-sm" data-cls-html="${escapeHtml(groupExamId)}:${escapeHtml(groupExamCode)}:${escapeHtml(s.studentClass)}">Bài làm Lớp ${escapeHtml(s.studentClass)} (HTML)</button>
                          <button type="button" class="btn btn-danger btn-sm" data-cls-del-subs="${escapeHtml(s.studentClass)}">Xóa điểm Lớp ${escapeHtml(s.studentClass)}</button>
                        </div>
                      `
                        : ''
                    }
                  </div>
                </td>
              </tr>
            `);
          }

          const attInfo = attemptMetaById.get(s.id);
          rowsHtml.push(`
            <tr>
              <td>${stuStt !== null ? `<span class="chip">${stuStt}</span>` : '<span class="muted">—</span>'}</td>
              <td>
                <strong>${escapeHtml(s.studentName)}</strong>
                ${
                  attInfo
                    ? `<span class="chip info" style="margin-left:6px;">Lần ${attInfo.attemptNo}/${attInfo.totalAttempts}</span>`
                    : ''
                }
              </td>
              <td>
                <span class="chip">${escapeHtml(clsLabel)}</span>
                ${s.studentCode ? `<div class="muted">SBD: ${escapeHtml(s.studentCode)}</div>` : ''}
              </td>
              <td>
                <span class="chip">${escapeHtml(s.examCode)}</span>
                <div class="muted" style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.examTitle)}</div>
              </td>
              <td>
                <span class="chip ${s.score10 >= 5 ? 'success' : 'danger'}" style="font-size:14px;">
                  ${s.score10} / 10
                </span>
                ${
                  s.signatureValid === false
                    ? '<div style="margin-top:4px;"><span class="chip danger">Cảnh báo: Điểm bị sửa</span></div>'
                    : ''
                }
              </td>
              <td>
                <strong>${s.earnedPoints}/${s.totalPoints}đ</strong>
                <div class="muted">${s.correctCount}/${s.questionCount} câu đúng</div>
              </td>
              <td>${formatDuration(s.durationSeconds)}</td>
              <td>${formatDateTime(s.submittedAt)}</td>
              <td>
                <div class="toolbar-group">
                  <button type="button" class="btn btn-soft btn-sm" data-inspect-sub="${escapeHtml(s.id)}">Xem bài làm</button>
                  <button type="button" class="btn btn-secondary btn-sm" data-save-sub-html="${escapeHtml(s.id)}" data-save-sub-name="${escapeHtml(s.studentName)}">Lưu bài HS</button>
                  <button type="button" class="btn btn-danger btn-sm" data-del-sub="${escapeHtml(s.id)}" data-del-stu="${escapeHtml(s.studentName)}" title="Xóa bài làm để cho học sinh làm lại">Cho thi lại</button>
                </div>
              </td>
            </tr>
          `);
        }

        return `
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:54px;">STT</th>
                <th>Học sinh</th>
                <th>Lớp / SBD</th>
                <th>Đề thi</th>
                <th>Điểm (Hệ 10)</th>
                <th>Chi tiết điểm</th>
                <th>Thời gian làm</th>
                <th>Thời điểm nộp</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>${rowsHtml.join('')}</tbody>
          </table>
        `;
      };

      statsHost.innerHTML = `
        <div class="stats-grid">
          <div class="stat-card">
            <div class="stat-label">Tổng bài làm</div>
            <div class="stat-value">${stats.count}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Điểm TB (Hệ 10)</div>
            <div class="stat-value">${stats.avgScore10}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Điểm cao nhất</div>
            <div class="stat-value">${stats.maxScore10}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Tỉ lệ đạt (&ge; 5.0)</div>
            <div class="stat-value">${stats.passRate}%</div>
          </div>
        </div>

        ${
          questionStats && questionStats.length > 0
            ? `
            <section class="teacher-section">
              <div class="teacher-section-head">
                <h2 class="teacher-section-title">
                  <span class="section-zone-badge">Khu vực 2</span>
                  <span>Tỉ lệ đúng từng câu hỏi (${questionStats.length} câu • ${escapeHtml(classTargetText)})</span>
                </h2>
                <button type="button" class="btn btn-secondary btn-sm" id="toggle-qstats-btn">
                  ${state.showQuestionStats ? 'Thu gọn bảng câu hỏi' : 'Xem chi tiết từng câu'}
                </button>
              </div>
              ${
                state.showQuestionStats
                  ? `
                  <div class="teacher-section-body">
                    <div class="table-wrap">
                      <table class="data-table">
                        <thead>
                          <tr>
                            <th>Câu</th>
                            <th>Dạng</th>
                            <th>Nội dung câu hỏi</th>
                            <th>Đúng</th>
                            <th>1 phần</th>
                            <th>Sai / Bỏ</th>
                            <th>Tỉ lệ đúng</th>
                          </tr>
                        </thead>
                        <tbody>
                          ${questionStats
                            .map(
                              (q) => `
                              <tr>
                                <td><strong>Câu ${q.questionOrder + 1}</strong></td>
                                <td><span class="chip">${escapeHtml(questionTypeLabel(q.questionType))}</span></td>
                                <td style="max-width:340px;">${escapeHtml(q.prompt)}</td>
                                <td><span class="chip success">${q.correctCount}</span></td>
                                <td>${q.partialCount > 0 ? `<span class="chip warning">${q.partialCount}</span>` : '0'}</td>
                                <td>${q.incorrectCount + q.unansweredCount}</td>
                                <td><strong>${q.correctRate}%</strong> (${q.avgEarnedPoints}/${q.maxPoints}đ)</td>
                              </tr>
                            `
                            )
                            .join('')}
                        </tbody>
                      </table>
                    </div>
                  </div>
                `
                  : ''
              }
            </section>
          `
            : ''
        }
      `;

      tableHost.innerHTML = renderSubmissionRows();

      statsHost.querySelector('#toggle-qstats-btn')?.addEventListener('click', () => {
        state.showQuestionStats = !state.showQuestionStats;
        renderDynamicArea();
      });

      const bindClsExport = (attr, format, filePrefix, ext) => {
        tableHost.querySelectorAll(`[${attr}]`).forEach((btn) => {
          btn.addEventListener('click', () =>
            withBusyButton(
              btn,
              async () => {
                const rawVal = btn.getAttribute(attr) || '';
                const [exId, exCode, clsName] = rawVal.split(':');
                try {
                  await downloadTeacherFile(
                    `/api/teacher/exams/${encodeURIComponent(exId)}/export?format=${format}&class=${encodeURIComponent(clsName)}`,
                    `${filePrefix}_Lop_${clsName}_${exCode}.${ext}`
                  );
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
              'Đang xuất...'
            )
          );
        });
      };

      bindClsExport('data-cls-xlsx', 'xlsx', 'KetQua', 'xlsx');
      bindClsExport('data-cls-stats-csv', 'stats-csv', 'ThongKeDiem', 'csv');
      bindClsExport('data-cls-stats-html', 'stats-html', 'ThongKeDiem', 'html');
      bindClsExport('data-cls-csv', 'csv', 'BangDiem', 'csv');
      bindClsExport('data-cls-html', 'html', 'ToanBoBaiLam', 'html');

      tableHost.querySelectorAll('[data-cls-del-subs]').forEach((btn) => {
        btn.addEventListener('click', () => {
          handleBulkDeleteFilteredSubmissions(btn.dataset.clsDelSubs, btn);
        });
      });

      tableHost.querySelectorAll('[data-inspect-sub]').forEach((btn) => {
        btn.addEventListener('click', () =>
          withBusyButton(btn, () => openSubmissionInspector(btn.dataset.inspectSub), 'Đang mở...')
        );
      });

      tableHost.querySelectorAll('[data-save-sub-html]').forEach((btn) => {
        btn.addEventListener('click', () =>
          withBusyButton(
            btn,
            async () => {
              try {
                await downloadTeacherFile(
                  `/api/teacher/submissions/${encodeURIComponent(btn.dataset.saveSubHtml)}/export?format=html`,
                  `BaiLam_${btn.dataset.saveSubName}.html`
                );
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang tải...'
          )
        );
      });

      tableHost.querySelectorAll('[data-del-sub]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (btn.disabled) return;
          const ok = await confirmDialog(
            'Xóa bài làm để cho học sinh thi lại?',
            `Xóa bài làm của "${btn.dataset.delStu}" sẽ mở khóa để học sinh này có thể làm lại bài thi.`,
            'Xóa & Cho thi lại',
            true
          );
          if (!ok) return;
          await withBusyButton(
            btn,
            async () => {
              try {
                await apiRequest(`/api/teacher/submissions/${encodeURIComponent(btn.dataset.delSub)}`, {
                  method: 'DELETE',
                  auth: true,
                });
                invalidateExamCache();
                invalidateSubmissionsCache();
                showToast('Đã xóa bài làm và mở khóa thi lại.', 'success');
                await loadAndRenderSubmissionsTab(container, { force: true });
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
            'Đang xóa...'
          );
        });
      });
    };

    const paintSubmissionsScaffold = () => {
      const baseData = getBestBaseData();
      const classes = baseData?.classes || [];
      state.draftExamId = state.selectedExamId;
      state.draftClass = state.selectedClass;
      state.draftSearchText = state.searchText;
      state.draftSortMode = state.sortMode;

      container.innerHTML = `
        <section class="teacher-section teacher-section--amber">
          <div class="teacher-section-head">
            <h2 class="teacher-section-title">
              <span class="section-zone-badge">Khu vực 1</span>
              <span>Xuất Báo cáo (.xlsx / CSV / HTML) &amp; Xóa DS Điểm</span>
            </h2>
            <button type="button" class="btn btn-secondary btn-sm" id="refresh-subs-btn">Làm mới</button>
          </div>
          <div class="teacher-section-body">
            <div class="export-action-bar" id="subs-export-host" style="margin-top:0;padding-top:0;border-top:none;"></div>
          </div>
        </section>

        <div id="subs-stats-host" class="teacher-tab-stack"></div>

        <section class="teacher-section teacher-section--indigo">
          <div class="teacher-section-head">
            <h2 class="teacher-section-title">
              <span class="section-zone-badge">Khu vực 3</span>
              <span>Bảng điểm &amp; Danh sách Bài làm Học sinh</span>
              <span class="chip primary" id="subs-count-badge">0 bài</span>
            </h2>
          </div>
          <div class="teacher-section-body" style="padding:0;">
            <div class="submissions-filter-panel">
              <div class="submissions-filter-row">
                <div class="submissions-filter-field">
                  <label for="filter-exam">Đề thi</label>
                  <select class="select" id="filter-exam">
                    <option value="">-- Tất cả bài thi --</option>
                    ${state.exams
                      .map(
                        (ex) =>
                          `<option value="${escapeHtml(ex.id)}" ${state.draftExamId === ex.id ? 'selected' : ''}>[${escapeHtml(ex.code)}] ${escapeHtml(ex.title)}</option>`
                      )
                      .join('')}
                  </select>
                </div>

                <div class="submissions-filter-field" style="max-width:190px;">
                  <label for="filter-class">Lớp theo dõi</label>
                  <select class="select" id="filter-class">
                    <option value="">Tất cả lớp</option>
                    ${classes
                      .map(
                        (cls) =>
                          `<option value="${escapeHtml(cls)}" ${state.draftClass === cls ? 'selected' : ''}>Lớp ${escapeHtml(cls)}</option>`
                      )
                      .join('')}
                  </select>
                </div>

                <div class="submissions-filter-field" style="max-width:225px;">
                  <label for="filter-sort">Sắp xếp theo</label>
                  <select class="select" id="filter-sort">
                    <option value="class" ${state.draftSortMode === 'class' ? 'selected' : ''}>Lớp &amp; STT</option>
                    <option value="name" ${state.draftSortMode === 'name' ? 'selected' : ''}>Lớp &amp; Tên</option>
                    <option value="time" ${state.draftSortMode === 'time' ? 'selected' : ''}>Mới nộp nhất</option>
                  </select>
                </div>

                <div class="submissions-filter-field">
                  <label for="filter-search">Tìm tên học sinh, SBD</label>
                  <input class="input" id="filter-search" placeholder="Nhập tên HS hoặc SBD..." value="${escapeHtml(state.draftSearchText)}" />
                </div>

                <div class="submissions-filter-actions">
                  <button type="button" class="btn btn-primary" id="apply-subs-filter-btn">Lọc</button>
                  <button type="button" class="btn btn-secondary" id="reset-subs-filter-btn">Đặt lại</button>
                </div>
              </div>
              <div id="filter-status-hint" class="submissions-filter-hint"></div>
            </div>

            <div class="table-wrap" id="subs-table-host" style="border:none;border-radius:0;"></div>
          </div>
        </section>
      `;

      renderExportControls();
      renderDynamicArea();
      syncFilterStatusHint();

      const examSel = document.getElementById('filter-exam');
      const classSel = document.getElementById('filter-class');
      const sortSel = document.getElementById('filter-sort');
      const searchInput = document.getElementById('filter-search');
      const applyFilterBtn = document.getElementById('apply-subs-filter-btn');
      const resetFilterBtn = document.getElementById('reset-subs-filter-btn');

      examSel.addEventListener('change', (e) => {
        state.draftExamId = e.target.value;
        state.draftClass = '';
        const cachedExamEntry = getCachedSubsEntry(state.draftExamId);
        syncClassSelectOptions(
          (cachedExamEntry?.data?.classes) || (getBestBaseData()?.classes || []),
          state.draftClass
        );
        syncFilterStatusHint();
      });

      classSel.addEventListener('change', (e) => {
        state.draftClass = e.target.value;
        syncFilterStatusHint();
      });

      sortSel.addEventListener('change', (e) => {
        state.draftSortMode = e.target.value;
        syncFilterStatusHint();
      });

      searchInput.addEventListener('input', (e) => {
        state.draftSearchText = e.target.value;
        syncFilterStatusHint();
      });

      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applySubmissionFilters(applyFilterBtn);
        }
      });

      applyFilterBtn.addEventListener('click', () => applySubmissionFilters(applyFilterBtn));

      resetFilterBtn.addEventListener('click', async () => {
        state.draftExamId = '';
        state.draftClass = '';
        state.draftSortMode = 'class';
        state.draftSearchText = '';
        examSel.value = '';
        sortSel.value = 'class';
        searchInput.value = '';
        await applySubmissionFilters(resetFilterBtn);
      });

      const refreshSubsBtn = document.getElementById('refresh-subs-btn');
      refreshSubsBtn.addEventListener('click', () =>
        withBusyButton(
          refreshSubsBtn,
          async () => {
            invalidateSubmissionsCache(state.selectedExamId);
            await loadAndRenderSubmissionsTab(container, { force: true });
          },
          'Đang tải...'
        )
      );
    };

    try {
      const warmBase = getBestBaseData();
      if (!force && state.exams.length > 0 && warmBase) {
        paintSubmissionsScaffold();
        if (state.selectedExamId && state.selectedClass) refreshQuestionStatsForClass();

        const cachedExact = getCachedSubsEntry(state.selectedExamId);
        const isStale = !cachedExact || Date.now() - cachedExact.fetchedAt >= 3000;
        if (isStale) {
          const prevCount = (warmBase.submissions || []).length;
          const prevLatest = warmBase.submissions?.[0]?.submittedAt || '';
          fetchSubmissionsForExam(state.selectedExamId, true)
            .then((fresh) => {
              if (state.tab !== 'submissions' || !container.isConnected) return;
              const freshLatest = fresh.submissions?.[0]?.submittedAt || '';
              if (
                !cachedExact ||
                (fresh.submissions || []).length !== prevCount ||
                freshLatest !== prevLatest ||
                state.selectedExamId
              ) {
                syncClassSelectOptions(fresh.classes || []);
                renderExportControls();
                renderDynamicArea();
              }
            })
            .catch(() => {});
        }
        return;
      }

      if (!force || !warmBase) {
        container.innerHTML = `<div class="card empty-state">Đang tải danh sách bài làm...</div>`;
      }

      const tasks = [fetchSubmissionsForExam(state.selectedExamId, force)];
      if (state.exams.length === 0) tasks.push(refreshExams(false));
      await Promise.all(tasks);

      if (state.tab === 'submissions' && container.isConnected) {
        paintSubmissionsScaffold();
        if (state.selectedExamId && state.selectedClass) refreshQuestionStatsForClass();
      }
    } catch (err) {
      container.innerHTML = `<div class="card empty-state">${escapeHtml(err.message)}</div>`;
    }
  }

  async function openSubmissionInspector(submissionId) {
    try {
      const data = await apiRequest(`/api/teacher/submissions/${encodeURIComponent(submissionId)}`, {
        auth: true,
      });
      const sub = data.submission;
      const reviewHtml = renderReviewItemsHtml(sub.items || []);

      const headerSummaryHtml = `
        <div class="card" style="background:#f8f9fa;box-shadow:none;">
          <div class="school-header-title">Trường Tiểu học Hùng Vương</div>
          <div class="score-banner">
            <div class="score-circle">
              <strong>${sub.score10}</strong>
              <span>Thang 10</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:5px;">
              <div><strong>Bài thi:</strong> [${escapeHtml(sub.examCode)}] ${escapeHtml(sub.examTitle)}</div>
              <div>
                <strong>Học sinh:</strong> ${escapeHtml(sub.studentName)}
                ${sub.studentClass ? ` • <strong>Lớp:</strong> ${escapeHtml(sub.studentClass)}` : ''}
                ${sub.studentCode ? ` • <strong>SBD:</strong> ${escapeHtml(sub.studentCode)}` : ''}
              </div>
              <div>
                <strong>Điểm:</strong> ${sub.earnedPoints} / ${sub.totalPoints} điểm
                &nbsp;|&nbsp;
                <strong>Đúng hoàn toàn:</strong> ${sub.correctCount} / ${sub.questionCount} câu
              </div>
              <div class="muted">
                Thời gian làm: ${formatDuration(sub.durationSeconds)} • Nộp lúc: ${formatDateTime(sub.submittedAt)}
              </div>
            </div>
          </div>
        </div>
      `;

      openModal({
        title: `Chi tiết bài làm: ${sub.studentName} (${sub.studentClass || '—'})`,
        bodyHtml: `${headerSummaryHtml}${reviewHtml}`,
        footerHtml: `
          <button type="button" class="btn btn-primary" id="save-sub-file-btn">Lưu bài làm (HTML)</button>
          <button type="button" class="btn btn-secondary" id="print-sub-btn">In bài làm</button>
          <button type="button" class="btn btn-exit" data-modal-close>Đóng</button>
        `,
        onMount(dialog) {
          const saveSubBtn = dialog.querySelector('#save-sub-file-btn');
          saveSubBtn.addEventListener('click', () =>
            withBusyButton(
              saveSubBtn,
              async () => {
                try {
                  await downloadTeacherFile(
                    `/api/teacher/submissions/${encodeURIComponent(sub.id)}/export?format=html`,
                    `BaiLam_${sub.studentName}.html`
                  );
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
              'Đang tải...'
            )
          );

          dialog.querySelector('#print-sub-btn').addEventListener('click', () => {
            let printSheet = document.getElementById('print-only-sheet');
            if (!printSheet) {
              printSheet = document.createElement('div');
              printSheet.id = 'print-only-sheet';
              printSheet.className = 'print-only-sheet form-container';
              document.body.appendChild(printSheet);
            }
            printSheet.innerHTML = `${headerSummaryHtml}${reviewHtml}`;
            document.body.classList.add('printing-sheet');
            window.addEventListener(
              'afterprint',
              () => document.body.classList.remove('printing-sheet'),
              { once: true }
            );
            window.print();
          });
        },
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderSettingsTab(container, urls, sheetUrl) {
    const basePageUrl = window.location.href.split('#')[0].replace(/\/(index\.html)?$/, '');
    const effectiveUrls = urls.length > 0 ? urls : [basePageUrl];
    const urlRows = effectiveUrls
      .map(
        (u) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:#f8f9fa;">
          <code>${escapeHtml(u)}</code>
          <button type="button" class="btn btn-secondary btn-sm" data-copy-url="${escapeHtml(u)}">Sao chép</button>
        </div>
      `
      )
      .join('');

    const teacherDirectUrl = `${basePageUrl}/#/teacher`;
    const backendLabel = isGasBackend()
      ? 'Google Sheets + Google Apps Script (Chạy online 24/7)'
      : 'Máy chủ Node.js + SQLite cục bộ';

    container.innerHTML = `
      <div class="form-grid">
        <section class="teacher-section">
          <div class="teacher-section-head">
            <h2 class="teacher-section-title">
              <span class="section-zone-badge">Khu vực 1</span>
              <span>Địa chỉ truy cập &amp; Nơi lưu dữ liệu</span>
            </h2>
          </div>
          <div class="teacher-section-body">
            <div style="margin-bottom:12px;">
              <span class="chip primary">Chế độ: ${escapeHtml(backendLabel)}</span>
            </div>
            ${
              sheetUrl
                ? `<div style="margin-bottom:12px;"><a href="${escapeHtml(sheetUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-soft btn-sm">Mở Google Sheet dữ liệu</a></div>`
                : ''
            }
            <p class="muted" style="margin-bottom:8px;">Link học sinh:</p>
            <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
              ${urlRows}
            </div>
            <h4 style="margin:0 0 6px;font-size:14px;">Link Giáo viên:</h4>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--theme-soft);">
              <code>${escapeHtml(teacherDirectUrl)}</code>
              <button type="button" class="btn btn-primary btn-sm" data-copy-url="${escapeHtml(teacherDirectUrl)}">Sao chép</button>
            </div>
          </div>
        </section>

        <section class="teacher-section teacher-section--indigo">
          <div class="teacher-section-head">
            <h2 class="teacher-section-title">
              <span class="section-zone-badge">Khu vực 2</span>
              <span>Bảo mật &amp; Đổi mã PIN Giáo viên</span>
            </h2>
          </div>
          <div class="teacher-section-body">
            <form id="change-pin-form" style="display:flex;flex-direction:column;gap:12px;">
              <div class="field">
                <label>Mã PIN hiện tại</label>
                <input type="password" class="input" id="cur-pin" required />
              </div>
              <div class="field">
                <label>Mã PIN mới (tối thiểu 4 ký tự)</label>
                <input type="password" class="input" id="new-pin" minlength="4" maxlength="32" required />
              </div>
              <div class="field">
                <label>Nhập lại mã PIN mới</label>
                <input type="password" class="input" id="confirm-pin" minlength="4" maxlength="32" required />
              </div>
              <button type="submit" class="btn btn-primary" id="change-pin-btn">Lưu mã PIN mới</button>
            </form>
          </div>
        </section>
      </div>
    `;

    container.querySelectorAll('[data-copy-url]').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.dataset.copyUrl));
    });

    const changePinForm = document.getElementById('change-pin-form');
    const changePinBtn = document.getElementById('change-pin-btn');
    changePinForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const currentPin = document.getElementById('cur-pin').value;
      const newPin = document.getElementById('new-pin').value;
      const confirmPin = document.getElementById('confirm-pin').value;
      if (newPin !== confirmPin) {
        showToast('Mã PIN mới nhập lại không khớp.', 'error');
        return;
      }
      withBusyButton(
        changePinBtn,
        async () => {
          try {
            await apiRequest('/api/teacher/pin', {
              method: 'PUT',
              body: { currentPin, newPin },
              auth: true,
            });
            showToast('Đổi mã PIN giáo viên thành công!', 'success');
            changePinForm.reset();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
        'Đang lưu...'
      );
    });
  }

  renderShell();
}

function createBlankExam() {
  return {
    id: null,
    code: '',
    title: '',
    subject: 'Tin học Tiểu học',
    description: '',
    durationMinutes: 15,
    isActive: true,
    shuffleQuestions: true,
    shuffleOptions: true,
    allowMultipleAttempts: false,
    showResultAfterSubmit: true,
    requireStudentCode: false,
    allowedClassMode: 'open_classes',
    allowedClassIds: [],
    themeColor: DEFAULT_THEME_COLOR,
    questions: [createBlankQuestion('single_choice')],
  };
}

function createBlankQuestion(type, preset = '3-2-reuse') {
  if (type === 'single_choice') {
    return {
      type: 'single_choice',
      prompt: '',
      imageUrl: '',
      points: 1,
      explanation: '',
      config: {
        options: [
          { id: 'A', text: '' },
          { id: 'B', text: '' },
          { id: 'C', text: '' },
          { id: 'D', text: '' },
        ],
        correctOptionId: 'A',
      },
    };
  }
  if (type === 'true_false') {
    return {
      type: 'true_false',
      prompt: '',
      imageUrl: '',
      points: 1,
      explanation: '',
      config: {
        correctAnswer: true,
        trueLabel: 'Đúng',
        falseLabel: 'Sai',
      },
    };
  }
  return {
    type: 'matching',
    prompt: '',
    imageUrl: '',
    points: 1.5,
    explanation: '',
    config: buildMatchingPreset(preset),
  };
}

function buildMatchingPreset(preset) {
  if (preset === '2-3-distractor') {
    return {
      leftItems: [
        { id: 'L1', text: '' },
        { id: 'L2', text: '' },
      ],
      rightItems: [
        { id: 'R1', text: '' },
        { id: 'R2', text: '' },
        { id: 'R3', text: '' },
      ],
      correctPairs: { L1: 'R1', L2: 'R2' },
      allowReuseRight: false,
      allowUnmatched: false,
      partialCredit: true,
    };
  }
  if (preset === '3-2-unmatched') {
    return {
      leftItems: [
        { id: 'L1', text: '' },
        { id: 'L2', text: '' },
        { id: 'L3', text: '' },
      ],
      rightItems: [
        { id: 'R1', text: '' },
        { id: 'R2', text: '' },
      ],
      correctPairs: { L1: 'R1', L2: 'R2', L3: null },
      allowReuseRight: false,
      allowUnmatched: true,
      partialCredit: true,
    };
  }
  return {
    leftItems: [
      { id: 'L1', text: '' },
      { id: 'L2', text: '' },
      { id: 'L3', text: '' },
    ],
    rightItems: [
      { id: 'R1', text: '' },
      { id: 'R2', text: '' },
    ],
    correctPairs: { L1: 'R1', L2: 'R2', L3: 'R1' },
    allowReuseRight: true,
    allowUnmatched: false,
    partialCredit: true,
  };
}

/**
 * Interactive Exam Builder supporting all 3 question types, per-question point setup, and class permissions.
 */
function renderExamBuilder(app, initialExam, classes, { onCancel, onSaved }) {
  const exam = JSON.parse(JSON.stringify(initialExam));
  if (!exam.allowedClassMode) exam.allowedClassMode = 'open_classes';
  if (!Array.isArray(exam.allowedClassIds)) exam.allowedClassIds = [];
  exam.allowMultipleAttempts = Boolean(exam.allowMultipleAttempts);
  exam.themeColor = resolveThemeColor(exam.themeColor);

  function totalPoints() {
    return (
      Math.round(
        exam.questions.reduce((acc, q) => acc + (Number(q.points) || 0), 0) * 100
      ) / 100
    );
  }

  function render() {
    applyThemeColor(exam.themeColor);

    const questionsHtml = exam.questions
      .map((q, qIdx) => renderBuilderQuestionCard(q, qIdx, exam.questions.length))
      .join('');

    const classCheckboxesHtml =
      classes.length === 0
        ? `<span class="muted">Chưa có lớp nào được tạo trong mục Lớp &amp; Danh sách HS.</span>`
        : classes
            .map(
              (c) => `
              <label class="switch-row" style="padding:6px 10px;border:1px solid var(--border);border-radius:8px;background:#fff;">
                <input type="checkbox" data-ex-cls-id="${escapeHtml(c.id)}" ${
                exam.allowedClassIds.includes(c.id) ? 'checked' : ''
              } />
                <span>Lớp ${escapeHtml(c.name)} (Khối ${c.grade})</span>
              </label>
            `
            )
            .join('');

    app.innerHTML = `
      <div class="form-container" style="max-width:880px;">
        <div class="card toolbar">
          <button type="button" class="btn btn-back" id="builder-back-btn">← Quay lại danh sách</button>
          <div class="toolbar-group">
            <span class="chip primary" id="builder-summary-chip">${exam.questions.length} câu hỏi • Tổng ${totalPoints()} điểm</span>
            <button type="button" class="btn btn-soft btn-sm" id="builder-upload-docx-btn">Nạp từ file Word (.docx)</button>
            <button type="button" class="btn btn-primary" id="builder-save-top-btn">Lưu đề thi</button>
          </div>
        </div>

        <div class="card form-header-card">
          <h2 style="margin-top:0;">${exam.id ? 'Chỉnh sửa đề thi' : 'Tạo đề thi mới'}</h2>
          <div class="form-grid">
            <div class="field" style="grid-column:span 2;">
              <label>Tiêu đề bài thi <span class="req">*</span></label>
              <input class="input" id="ex-title" value="${escapeHtml(exam.title)}" placeholder="Ví dụ: Kiểm tra Lý thuyết Tin học Lớp 4" />
            </div>
            <div class="field">
              <label>Mã đề</label>
              <input class="input" id="ex-code" value="${escapeHtml(exam.code)}" placeholder="VD: TIN4GK1 (trống = tự tạo)" style="text-transform:uppercase;" />
            </div>
            <div class="field">
              <label>Môn học</label>
              <input class="input" id="ex-subject" value="${escapeHtml(exam.subject)}" placeholder="Ví dụ: Tin học 4" />
            </div>
            <div class="field">
              <label>Thời gian (phút, 0 = không giới hạn)</label>
              <input type="number" min="0" max="360" class="input" id="ex-duration" value="${exam.durationMinutes}" />
            </div>
            <div class="field" style="grid-column:1 / -1;">
              <label>
                Màu chủ đề giao diện đề thi
                <span class="chip" id="ex-color-name-chip" style="margin-left:8px;">${escapeHtml(
                  THEME_COLOR_OPTIONS.find((item) => item.color === exam.themeColor)?.label || exam.themeColor
                )}</span>
              </label>
              <div class="color-swatches">
                ${THEME_COLOR_OPTIONS.map(
                  (item) =>
                    `<button type="button" class="color-swatch ${
                      exam.themeColor === item.color ? 'active' : ''
                    }" data-color="${item.color}" data-color-label="${escapeHtml(
                      item.label
                    )}" style="background:${item.color};" title="${escapeHtml(
                      item.label
                    )}" aria-label="Chọn màu ${escapeHtml(item.label)}"></button>`
                ).join('')}
              </div>
            </div>
            <div class="field" style="grid-column:1 / -1;">
              <label>Mô tả (tùy chọn)</label>
              <textarea class="textarea" id="ex-desc" placeholder="Mô tả ngắn...">${escapeHtml(exam.description)}</textarea>
            </div>
          </div>

          <div style="margin-top:14px;padding-top:12px;border-top:1px solid #eef0f2;">
            <strong style="display:block;margin-bottom:8px;">Lớp được vào thi:</strong>
            <div style="display:flex;flex-wrap:wrap;gap:16px;margin-bottom:10px;">
              <label class="switch-row">
                <input type="radio" name="ex_cls_mode" value="open_classes" ${exam.allowedClassMode !== 'selected' ? 'checked' : ''} />
                <span>Theo lớp đang mở</span>
              </label>
              <label class="switch-row">
                <input type="radio" name="ex_cls_mode" value="selected" ${exam.allowedClassMode === 'selected' ? 'checked' : ''} />
                <span>Chỉ các lớp chọn bên dưới</span>
              </label>
            </div>
            ${
              exam.allowedClassMode === 'selected'
                ? `<div style="display:flex;flex-wrap:wrap;gap:8px;padding:10px;background:#f8f9fa;border-radius:8px;">${classCheckboxesHtml}</div>`
                : ''
            }
          </div>

          <div style="margin-top:14px;padding-top:12px;border-top:1px solid #eef0f2;">
            <strong style="display:block;margin-bottom:8px;">Số lượt làm bài của mỗi học sinh:</strong>
            <div style="display:flex;flex-wrap:wrap;gap:12px;">
              <label class="switch-row" style="padding:8px 12px;border:1.5px solid ${
                !exam.allowMultipleAttempts ? 'var(--theme-color)' : 'var(--border)'
              };border-radius:9px;background:${!exam.allowMultipleAttempts ? 'var(--theme-soft)' : '#fff'};">
                <input type="radio" name="ex_attempt_mode" value="single" ${
                  !exam.allowMultipleAttempts ? 'checked' : ''
                } />
                <span><strong>Chỉ được làm 1 lần</strong> (Thi chính thức — nộp xong khóa tên)</span>
              </label>
              <label class="switch-row" style="padding:8px 12px;border:1.5px solid ${
                exam.allowMultipleAttempts ? 'var(--theme-color)' : 'var(--border)'
              };border-radius:9px;background:${exam.allowMultipleAttempts ? 'var(--theme-soft)' : '#fff'};">
                <input type="radio" name="ex_attempt_mode" value="multiple" ${
                  exam.allowMultipleAttempts ? 'checked' : ''
                } />
                <span><strong>Được làm nhiều lần</strong> (Ôn luyện — lưu lại toàn bộ các lượt thi)</span>
              </label>
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:16px;margin-top:14px;padding-top:12px;border-top:1px solid #eef0f2;">
            <label class="switch-row">
              <input type="checkbox" id="ex-active" ${exam.isActive ? 'checked' : ''} />
              <span>Mở đề thi</span>
            </label>
            <label class="switch-row">
              <input type="checkbox" id="ex-show-result" ${exam.showResultAfterSubmit ? 'checked' : ''} />
              <span>Hiện điểm sau khi nộp</span>
            </label>
            <label class="switch-row">
              <input type="checkbox" id="ex-shuffle" ${exam.shuffleQuestions ? 'checked' : ''} />
              <span>Xáo trộn câu hỏi</span>
            </label>
            <label class="switch-row">
              <input type="checkbox" id="ex-shuffle-options" ${exam.shuffleOptions !== false ? 'checked' : ''} />
              <span>Xáo trộn đáp án</span>
            </label>
          </div>
        </div>

        <div class="card total-score-bar">
          <div class="toolbar">
            <div class="toolbar-group">
              <strong>Tổng số điểm các câu hỏi:</strong>
              <span class="chip primary" id="builder-total-badge">${totalPoints()} điểm (${exam.questions.length} câu)</span>
            </div>
            <div class="toolbar-group">
              <label class="total-score-input-wrap" for="ex-target-total">
                <span>Đặt tổng điểm:</span>
                <input type="number" step="0.25" min="0.5" max="2000" class="input" id="ex-target-total" value="${totalPoints()}" style="width:94px;padding:6px 8px;font-weight:700;" />
              </label>
              <button type="button" class="btn btn-primary btn-sm" id="apply-total-equal-btn" title="Chia đều tổng điểm này cho tất cả câu hỏi">Chia đều</button>
              <button type="button" class="btn btn-soft btn-sm" id="apply-total-scale-btn" title="Giữ nguyên tỉ lệ điểm hiện tại giữa các câu và quy về tổng điểm mới">Theo tỉ lệ</button>
              <button type="button" class="btn btn-secondary btn-sm" data-preset-total="10">= 10đ</button>
              <button type="button" class="btn btn-secondary btn-sm" data-preset-total="20">= 20đ</button>
            </div>
          </div>
        </div>

        ${questionsHtml}

        <div class="card">
          <div style="font-weight:600;margin-bottom:10px;">Thêm câu hỏi mới:</div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-soft" data-add-q="single_choice">+ Trắc nghiệm 1 lựa chọn</button>
            <button type="button" class="btn btn-soft" data-add-q="true_false">+ Câu hỏi Đúng / Sai (HS tự ghi Đ/S)</button>
            <button type="button" class="btn btn-soft" data-add-q="matching" data-preset="3-2-reuse">+ Ghép nối (3 trái - 2 phải)</button>
            <button type="button" class="btn btn-soft" data-add-q="matching" data-preset="2-3-distractor">+ Ghép nối (2 trái - 3 phải)</button>
          </div>
        </div>

        <div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
          <button type="button" class="btn btn-exit" id="builder-cancel-btn">Thoát / Hủy bỏ</button>
          <button type="button" class="btn btn-primary btn-lg" id="builder-save-bottom-btn">Lưu toàn bộ đề thi</button>
        </div>
      </div>
    `;

    bindBuilderEvents();
  }

  function renderBuilderQuestionCard(q, qIdx, totalCount) {
    let typeSpecificHtml = '';

    if (q.type === 'single_choice') {
      typeSpecificHtml = `
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${q.config.options
            .map((opt, oIdx) => {
              const optImg = opt.imageUrl || '';
              return `
              <div class="builder-item-block">
                <div class="builder-item-row">
                  <input type="radio" name="correct_${qIdx}" value="${escapeHtml(opt.id)}" ${q.config.correctOptionId === opt.id ? 'checked' : ''} data-sc-correct="${qIdx}" title="Đặt làm đáp án đúng" />
                  <span class="option-badge">${escapeHtml(opt.id)}</span>
                  <input class="input" value="${escapeHtml(opt.text)}" placeholder="Đáp án ${escapeHtml(opt.id)} (có thể bỏ trống nếu dùng ảnh)" data-sc-opt="${qIdx}:${oIdx}" />
                  <label class="btn btn-soft btn-sm" style="cursor:pointer;" title="Chèn ảnh cho đáp án ${escapeHtml(opt.id)}">
                    + Ảnh
                    <input type="file" accept="image/*" hidden data-sc-img-file="${qIdx}:${oIdx}" />
                  </label>
                  ${
                    q.config.options.length > 2
                      ? `<button type="button" class="btn btn-danger btn-sm" data-sc-remove="${qIdx}:${oIdx}">Xóa</button>`
                      : ''
                  }
                </div>
                ${
                  isSafeImageUrl(optImg)
                    ? `
                    <div class="builder-mini-img-wrap">
                      <img src="${escapeHtml(optImg)}" alt="Ảnh đáp án ${escapeHtml(opt.id)}" class="builder-mini-img" />
                      <button type="button" class="btn btn-danger btn-sm" data-sc-img-clear="${qIdx}:${oIdx}">Xóa ảnh</button>
                    </div>
                  `
                    : ''
                }
              </div>
            `;
            })
            .join('')}
          ${
            q.config.options.length < 8
              ? `<div><button type="button" class="btn btn-secondary btn-sm" data-sc-add="${qIdx}">+ Thêm lựa chọn</button></div>`
              : ''
          }
        </div>
      `;
    } else if (q.type === 'true_false') {
      typeSpecificHtml = `
        <div class="builder-subbox">
          <div class="field">
            <label>Đáp án đúng:</label>
            <div class="tf-grid">
              <label class="tf-option ${q.config.correctAnswer === true ? 'selected-true' : ''}" style="padding:10px;">
                <input type="radio" name="tf_${qIdx}" value="true" ${q.config.correctAnswer === true ? 'checked' : ''} data-tf-correct="${qIdx}" />
                <span>✓ Đúng (Đ)</span>
              </label>
              <label class="tf-option ${q.config.correctAnswer === false ? 'selected-false' : ''}" style="padding:10px;">
                <input type="radio" name="tf_${qIdx}" value="false" ${q.config.correctAnswer === false ? 'checked' : ''} data-tf-correct="${qIdx}" />
                <span>✕ Sai (S)</span>
              </label>
            </div>
          </div>
        </div>
      `;
    } else if (q.type === 'matching') {
      const rightLetter = (idx) => String.fromCharCode(65 + idx);
      typeSpecificHtml = `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="toolbar-group">
            <span class="muted">Mẫu nhanh:</span>
            <button type="button" class="btn btn-secondary btn-sm" data-m-preset="${qIdx}:3-2-reuse">3 trái - 2 phải (nhiều-1)</button>
            <button type="button" class="btn btn-secondary btn-sm" data-m-preset="${qIdx}:3-2-unmatched">3 trái - 2 phải (1 mục trái không nối)</button>
            <button type="button" class="btn btn-secondary btn-sm" data-m-preset="${qIdx}:2-3-distractor">2 trái - 3 phải (1 đáp án nhiễu)</button>
          </div>

          <div class="builder-matching-grid">
            <div class="builder-subbox">
              <strong>Cột A (Bên trái - ${q.config.leftItems.length} mục)</strong>
              ${q.config.leftItems
                .map((l, lIdx) => {
                  const lImg = l.imageUrl || '';
                  return `
                  <div class="builder-item-block">
                    <div class="builder-item-row">
                      <span class="match-num-badge">${lIdx + 1}</span>
                      <input class="input" value="${escapeHtml(l.text)}" placeholder="Mục cột A #${lIdx + 1} (hoặc chèn ảnh)" data-m-left="${qIdx}:${lIdx}" />
                      <label class="btn btn-soft btn-sm" style="cursor:pointer;" title="Chèn ảnh cho mục Cột A">
                        + Ảnh
                        <input type="file" accept="image/*" hidden data-m-left-img-file="${qIdx}:${lIdx}" />
                      </label>
                      ${
                        q.config.leftItems.length > 2
                          ? `<button type="button" class="btn btn-danger btn-sm" data-m-rm-left="${qIdx}:${lIdx}">×</button>`
                          : ''
                      }
                    </div>
                    ${
                      isSafeImageUrl(lImg)
                        ? `<div class="builder-mini-img-wrap"><img src="${escapeHtml(lImg)}" alt="Ảnh cột A" class="builder-mini-img" /><button type="button" class="btn btn-danger btn-sm" data-m-left-img-clear="${qIdx}:${lIdx}">Xóa ảnh</button></div>`
                        : ''
                    }
                  </div>
                `;
                })
                .join('')}
              ${
                q.config.leftItems.length < 8
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-m-add-left="${qIdx}">+ Thêm mục Cột A</button>`
                  : ''
              }
            </div>

            <div class="builder-subbox">
              <strong>Cột B (Bên phải - ${q.config.rightItems.length} mục)</strong>
              ${q.config.rightItems
                .map((r, rIdx) => {
                  const rImg = r.imageUrl || '';
                  return `
                  <div class="builder-item-block">
                    <div class="builder-item-row">
                      <span class="match-num-badge">${rightLetter(rIdx)}</span>
                      <input class="input" value="${escapeHtml(r.text)}" placeholder="Lựa chọn cột B ${rightLetter(rIdx)} (hoặc chèn ảnh)" data-m-right="${qIdx}:${rIdx}" />
                      <label class="btn btn-soft btn-sm" style="cursor:pointer;" title="Chèn ảnh cho mục Cột B">
                        + Ảnh
                        <input type="file" accept="image/*" hidden data-m-right-img-file="${qIdx}:${rIdx}" />
                      </label>
                      ${
                        q.config.rightItems.length > 2
                          ? `<button type="button" class="btn btn-danger btn-sm" data-m-rm-right="${qIdx}:${rIdx}">×</button>`
                          : ''
                      }
                    </div>
                    ${
                      isSafeImageUrl(rImg)
                        ? `<div class="builder-mini-img-wrap"><img src="${escapeHtml(rImg)}" alt="Ảnh cột B" class="builder-mini-img" /><button type="button" class="btn btn-danger btn-sm" data-m-right-img-clear="${qIdx}:${rIdx}">Xóa ảnh</button></div>`
                        : ''
                    }
                  </div>
                `;
                })
                .join('')}
              ${
                q.config.rightItems.length < 8
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-m-add-right="${qIdx}">+ Thêm mục Cột B</button>`
                  : ''
              }
            </div>
          </div>

          <div class="builder-subbox">
            <strong>Thiết lập cặp ghép đúng:</strong>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${q.config.leftItems
                .map((l, lIdx) => {
                  const cur = q.config.correctPairs[l.id];
                  return `
                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                      <span style="min-width:180px;font-weight:600;">${lIdx + 1}. ${escapeHtml(l.text || `(Mục A #${lIdx + 1})`)}</span>
                      <span>→</span>
                      <select class="select" style="flex:1;min-width:220px;" data-m-pair="${qIdx}:${escapeHtml(l.id)}">
                        ${q.config.rightItems
                          .map(
                            (r, rIdx) =>
                              `<option value="${escapeHtml(r.id)}" ${cur === r.id ? 'selected' : ''}>${rightLetter(rIdx)}. ${escapeHtml(r.text || `(Mục B ${rightLetter(rIdx)})`)}</option>`
                          )
                          .join('')}
                        <option value="__NONE__" ${cur === null ? 'selected' : ''}>(Không ghép với mục nào)</option>
                      </select>
                    </div>
                  `;
                })
                .join('')}
            </div>

            <div style="display:flex;flex-wrap:wrap;gap:14px;margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
              <label class="switch-row">
                <input type="checkbox" ${q.config.allowReuseRight ? 'checked' : ''} data-m-flag="${qIdx}:allowReuseRight" />
                <span>Cho phép ghép nhiều-1</span>
              </label>
              <label class="switch-row">
                <input type="checkbox" ${q.config.allowUnmatched ? 'checked' : ''} data-m-flag="${qIdx}:allowUnmatched" />
                <span>Có mục không ghép</span>
              </label>
              <label class="switch-row">
                <input type="checkbox" ${q.config.partialCredit !== false ? 'checked' : ''} data-m-flag="${qIdx}:partialCredit" />
                <span>Tính điểm từng phần</span>
              </label>
            </div>
          </div>
        </div>
      `;
    }

    const qImageUrl = q.imageUrl || q.config?.imageUrl || '';
    const imgUrlInputVal = qImageUrl.startsWith('data:image/') ? '' : qImageUrl;
    const imgPreviewHtml = isSafeImageUrl(qImageUrl)
      ? `<div class="q-img-preview-wrap"><img src="${escapeHtml(qImageUrl)}" alt="Ảnh minh họa" class="q-img-preview" /><button type="button" class="btn btn-danger btn-sm" data-q-img-clear="${qIdx}">Xóa ảnh</button></div>`
      : '';

    return `
      <div class="card builder-question-card" data-q-idx="${qIdx}">
        <div class="builder-q-head">
          <div class="toolbar-group">
            <strong style="color:var(--theme-color);">Câu ${qIdx + 1}</strong>
            <select class="select" style="width:auto;" data-q-type="${qIdx}">
              <option value="single_choice" ${q.type === 'single_choice' ? 'selected' : ''}>Trắc nghiệm 1 lựa chọn</option>
              <option value="true_false" ${q.type === 'true_false' ? 'selected' : ''}>Đúng / Sai (Tự ghi Đ/S)</option>
              <option value="matching" ${q.type === 'matching' ? 'selected' : ''}>Ghép nối tương ứng</option>
            </select>
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;">
              <span>Điểm:</span>
              <input type="number" step="0.01" min="0.01" max="100" class="input" style="width:86px;padding:6px 8px;font-weight:700;" value="${q.points}" data-q-points="${qIdx}" />
            </label>
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-secondary btn-sm" data-q-move="${qIdx}:-1" ${qIdx === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="btn btn-secondary btn-sm" data-q-move="${qIdx}:1" ${qIdx === totalCount - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="btn btn-secondary btn-sm" data-q-dup="${qIdx}">Nhân bản</button>
            ${
              totalCount > 1
                ? `<button type="button" class="btn btn-danger btn-sm" data-q-del="${qIdx}">Xóa</button>`
                : ''
            }
          </div>
        </div>

        <div class="field" style="margin-bottom:10px;">
          <label>Nội dung câu hỏi <span class="req">*</span></label>
          <textarea class="textarea" data-q-prompt="${qIdx}" placeholder="Nhập nội dung câu hỏi...">${escapeHtml(q.prompt)}</textarea>
        </div>

        <div class="field" style="margin-bottom:14px;">
          <div class="q-img-builder-row">
            <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
              + Chọn ảnh từ máy
              <input type="file" accept="image/*" hidden data-q-img-file="${qIdx}" />
            </label>
            <input class="input" style="flex:1;min-width:220px;" value="${escapeHtml(imgUrlInputVal)}" placeholder="Hoặc dán link ảnh (https://...)" data-q-img-url="${qIdx}" />
          </div>
          <div data-q-img-slot="${qIdx}">${imgPreviewHtml}</div>
        </div>

        ${typeSpecificHtml}
      </div>
    `;
  }

  function bindBuilderEvents() {
    document.getElementById('builder-back-btn').addEventListener('click', onCancel);
    document.getElementById('builder-cancel-btn').addEventListener('click', onCancel);

    document.getElementById('builder-upload-docx-btn')?.addEventListener('click', () => {
      openDocxImportModal((importedExam) => {
        if (!exam.id && !exam.title.trim()) {
          exam.title = importedExam.title;
        }
        if (!exam.id && !exam.code.trim() && importedExam.code) {
          exam.code = importedExam.code;
        }
        if (importedExam.subject) exam.subject = importedExam.subject;
        if (importedExam.durationMinutes >= 0) exam.durationMinutes = importedExam.durationMinutes;
        exam.questions = importedExam.questions;
        render();
      });
    });

    const applyTargetTotalScore = (targetVal, mode = 'equal') => {
      try {
        const applied = distributeExamTotalPoints(exam.questions, targetVal, mode);
        render();
        showToast(
          mode === 'scale'
            ? `Đã quy đổi điểm theo tỉ lệ về tổng ${applied} điểm!`
            : `Đã chia đều tổng điểm = ${applied} điểm!`,
          'success'
        );
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    const targetTotalInput = document.getElementById('ex-target-total');
    document.getElementById('apply-total-equal-btn')?.addEventListener('click', () => {
      applyTargetTotalScore(targetTotalInput?.value, 'equal');
    });
    document.getElementById('apply-total-scale-btn')?.addEventListener('click', () => {
      applyTargetTotalScore(targetTotalInput?.value, 'scale');
    });
    targetTotalInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyTargetTotalScore(targetTotalInput.value, 'equal');
      }
    });
    app.querySelectorAll('[data-preset-total]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyTargetTotalScore(Number(btn.dataset.presetTotal), 'equal');
      });
    });

    document.getElementById('ex-title').addEventListener('input', (e) => (exam.title = e.target.value));
    document.getElementById('ex-code').addEventListener('input', (e) => (exam.code = e.target.value.toUpperCase()));
    document.getElementById('ex-subject').addEventListener('input', (e) => (exam.subject = e.target.value));
    document.getElementById('ex-duration').addEventListener('input', (e) => {
      exam.durationMinutes = Number.parseInt(e.target.value || '0', 10) || 0;
    });
    document.getElementById('ex-desc').addEventListener('input', (e) => (exam.description = e.target.value));
    document.getElementById('ex-active').addEventListener('change', (e) => (exam.isActive = e.target.checked));
    document.getElementById('ex-show-result').addEventListener('change', (e) => (exam.showResultAfterSubmit = e.target.checked));
    document.getElementById('ex-shuffle').addEventListener('change', (e) => (exam.shuffleQuestions = e.target.checked));
    document.getElementById('ex-shuffle-options').addEventListener('change', (e) => (exam.shuffleOptions = e.target.checked));

    app.querySelectorAll('input[name="ex_cls_mode"]').forEach((r) => {
      r.addEventListener('change', () => {
        exam.allowedClassMode = r.value;
        render();
      });
    });

    app.querySelectorAll('input[name="ex_attempt_mode"]').forEach((r) => {
      r.addEventListener('change', () => {
        exam.allowMultipleAttempts = r.value === 'multiple';
        render();
      });
    });

    app.querySelectorAll('[data-ex-cls-id]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const cid = cb.dataset.exClsId;
        const set = new Set(exam.allowedClassIds);
        if (cb.checked) set.add(cid);
        else set.delete(cid);
        exam.allowedClassIds = Array.from(set);
      });
    });

    app.querySelectorAll('[data-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        exam.themeColor = btn.dataset.color;
        render();
      });
    });

    app.querySelectorAll('[data-q-type]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const idx = Number(sel.dataset.qType);
        const old = exam.questions[idx];
        const next = createBlankQuestion(sel.value);
        next.prompt = old.prompt;
        next.points = old.points;
        next.explanation = old.explanation;
        const oldImg = old.imageUrl || old.config?.imageUrl || '';
        next.imageUrl = oldImg;
        if (oldImg) next.config.imageUrl = oldImg;
        exam.questions[idx] = next;
        render();
      });
    });

    app.querySelectorAll('[data-q-points]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const idx = Number(inp.dataset.qPoints);
        exam.questions[idx].points = Number(inp.value) || 0;
        const curTotal = totalPoints();
        const chip = document.getElementById('builder-summary-chip');
        if (chip) {
          chip.textContent = `${exam.questions.length} câu hỏi • Tổng ${curTotal} điểm`;
        }
        const totalBadge = document.getElementById('builder-total-badge');
        if (totalBadge) {
          totalBadge.textContent = `${curTotal} điểm (${exam.questions.length} câu)`;
        }
        const targetInp = document.getElementById('ex-target-total');
        if (targetInp && document.activeElement !== targetInp) {
          targetInp.value = String(curTotal);
        }
      });
    });

    app.querySelectorAll('[data-q-prompt]').forEach((ta) => {
      ta.addEventListener('input', () => {
        exam.questions[Number(ta.dataset.qPrompt)].prompt = ta.value;
      });
    });

    const syncQuestionImageSlot = (idx) => {
      const slot = app.querySelector(`[data-q-img-slot="${idx}"]`);
      if (!slot) return;
      const url = exam.questions[idx].imageUrl || '';
      slot.innerHTML = isSafeImageUrl(url)
        ? `<div class="q-img-preview-wrap"><img src="${escapeHtml(url)}" alt="Ảnh minh họa" class="q-img-preview" /><button type="button" class="btn btn-danger btn-sm" data-q-img-clear="${idx}">Xóa ảnh</button></div>`
        : '';
      slot.querySelector(`[data-q-img-clear="${idx}"]`)?.addEventListener('click', () => {
        exam.questions[idx].imageUrl = '';
        if (exam.questions[idx].config) delete exam.questions[idx].config.imageUrl;
        render();
      });
    };

    app.querySelectorAll('[data-q-img-url]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const idx = Number(inp.dataset.qImgUrl);
        const val = inp.value.trim();
        exam.questions[idx].imageUrl = val;
        if (exam.questions[idx].config) exam.questions[idx].config.imageUrl = val;
        syncQuestionImageSlot(idx);
      });
    });

    app.querySelectorAll('[data-q-img-file]').forEach((fileInp) => {
      fileInp.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        const idx = Number(fileInp.dataset.qImgFile);
        const labelBtn = fileInp.closest('label');
        fileInp.disabled = true;
        labelBtn?.classList.add('is-busy');
        try {
          const dataUrl = await compressImageFileToDataUrl(file);
          exam.questions[idx].imageUrl = dataUrl;
          if (!exam.questions[idx].config) exam.questions[idx].config = {};
          exam.questions[idx].config.imageUrl = dataUrl;
          render();
          showToast('Đã chèn ảnh vào câu hỏi!', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          fileInp.disabled = false;
          labelBtn?.classList.remove('is-busy');
        }
      });
    });

    app.querySelectorAll('[data-q-img-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qImgClear);
        exam.questions[idx].imageUrl = '';
        if (exam.questions[idx].config) delete exam.questions[idx].config.imageUrl;
        render();
      });
    });

    app.querySelectorAll('[data-q-move]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [idxStr, dirStr] = btn.dataset.qMove.split(':');
        const idx = Number(idxStr);
        const target = idx + Number(dirStr);
        if (target < 0 || target >= exam.questions.length) return;
        [exam.questions[idx], exam.questions[target]] = [exam.questions[target], exam.questions[idx]];
        render();
      });
    });

    app.querySelectorAll('[data-q-dup]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qDup);
        const clone = JSON.parse(JSON.stringify(exam.questions[idx]));
        delete clone.id;
        exam.questions.splice(idx + 1, 0, clone);
        render();
      });
    });

    app.querySelectorAll('[data-q-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qDel);
        if (exam.questions.length <= 1) return;
        exam.questions.splice(idx, 1);
        render();
      });
    });

    app.querySelectorAll('[data-sc-correct]').forEach((radio) => {
      radio.addEventListener('change', () => {
        exam.questions[Number(radio.dataset.scCorrect)].config.correctOptionId = radio.value;
      });
    });

    app.querySelectorAll('[data-sc-opt]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const [qIdx, oIdx] = inp.dataset.scOpt.split(':').map(Number);
        exam.questions[qIdx].config.options[oIdx].text = inp.value;
      });
    });

    app.querySelectorAll('[data-sc-img-file]').forEach((fileInp) => {
      fileInp.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        const [qIdx, oIdx] = fileInp.dataset.scImgFile.split(':').map(Number);
        const labelBtn = fileInp.closest('label');
        fileInp.disabled = true;
        labelBtn?.classList.add('is-busy');
        try {
          const dataUrl = await compressImageFileToDataUrl(file, { maxDim: 420, quality: 0.74 });
          exam.questions[qIdx].config.options[oIdx].imageUrl = dataUrl;
          render();
          showToast('Đã chèn ảnh vào đáp án!', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          fileInp.disabled = false;
          labelBtn?.classList.remove('is-busy');
        }
      });
    });

    app.querySelectorAll('[data-sc-img-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdx, oIdx] = btn.dataset.scImgClear.split(':').map(Number);
        delete exam.questions[qIdx].config.options[oIdx].imageUrl;
        render();
      });
    });

    app.querySelectorAll('[data-sc-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = exam.questions[Number(btn.dataset.scAdd)];
        const used = new Set(q.config.options.map((o) => o.id));
        let letter = 'A';
        for (let i = 0; i < 8; i += 1) {
          const candidate = String.fromCharCode(65 + i);
          if (!used.has(candidate)) {
            letter = candidate;
            break;
          }
        }
        q.config.options.push({ id: letter, text: '' });
        render();
      });
    });

    app.querySelectorAll('[data-sc-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdx, oIdx] = btn.dataset.scRemove.split(':').map(Number);
        const q = exam.questions[qIdx];
        if (q.config.options.length <= 2) return;
        const removed = q.config.options.splice(oIdx, 1)[0];
        if (q.config.correctOptionId === removed.id) {
          q.config.correctOptionId = q.config.options[0].id;
        }
        render();
      });
    });

    app.querySelectorAll('[data-tf-correct]').forEach((radio) => {
      radio.addEventListener('change', () => {
        const qIdx = Number(radio.dataset.tfCorrect);
        exam.questions[qIdx].config.correctAnswer = radio.value === 'true';
        render();
      });
    });

    app.querySelectorAll('[data-m-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdxStr, preset] = btn.dataset.mPreset.split(':');
        exam.questions[Number(qIdxStr)].config = buildMatchingPreset(preset);
        render();
      });
    });

    app.querySelectorAll('[data-m-left]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const [qIdx, lIdx] = inp.dataset.mLeft.split(':').map(Number);
        exam.questions[qIdx].config.leftItems[lIdx].text = inp.value;
      });
    });

    app.querySelectorAll('[data-m-right]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const [qIdx, rIdx] = inp.dataset.mRight.split(':').map(Number);
        exam.questions[qIdx].config.rightItems[rIdx].text = inp.value;
      });
    });

    app.querySelectorAll('[data-m-left-img-file]').forEach((fileInp) => {
      fileInp.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        const [qIdx, lIdx] = fileInp.dataset.mLeftImgFile.split(':').map(Number);
        const labelBtn = fileInp.closest('label');
        fileInp.disabled = true;
        labelBtn?.classList.add('is-busy');
        try {
          const dataUrl = await compressImageFileToDataUrl(file, { maxDim: 380, quality: 0.72 });
          exam.questions[qIdx].config.leftItems[lIdx].imageUrl = dataUrl;
          render();
          showToast('Đã chèn ảnh vào mục Cột A!', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          fileInp.disabled = false;
          labelBtn?.classList.remove('is-busy');
        }
      });
    });

    app.querySelectorAll('[data-m-left-img-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdx, lIdx] = btn.dataset.mLeftImgClear.split(':').map(Number);
        delete exam.questions[qIdx].config.leftItems[lIdx].imageUrl;
        render();
      });
    });

    app.querySelectorAll('[data-m-right-img-file]').forEach((fileInp) => {
      fileInp.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        const [qIdx, rIdx] = fileInp.dataset.mRightImgFile.split(':').map(Number);
        const labelBtn = fileInp.closest('label');
        fileInp.disabled = true;
        labelBtn?.classList.add('is-busy');
        try {
          const dataUrl = await compressImageFileToDataUrl(file, { maxDim: 380, quality: 0.72 });
          exam.questions[qIdx].config.rightItems[rIdx].imageUrl = dataUrl;
          render();
          showToast('Đã chèn ảnh vào mục Cột B!', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          fileInp.disabled = false;
          labelBtn?.classList.remove('is-busy');
        }
      });
    });

    app.querySelectorAll('[data-m-right-img-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdx, rIdx] = btn.dataset.mRightImgClear.split(':').map(Number);
        delete exam.questions[qIdx].config.rightItems[rIdx].imageUrl;
        render();
      });
    });

    app.querySelectorAll('[data-m-add-left]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = exam.questions[Number(btn.dataset.mAddLeft)];
        const newId = `L${Date.now().toString(36).slice(-4)}${q.config.leftItems.length + 1}`;
        q.config.leftItems.push({ id: newId, text: '' });
        q.config.correctPairs[newId] = q.config.rightItems[0].id;
        render();
      });
    });

    app.querySelectorAll('[data-m-rm-left]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdx, lIdx] = btn.dataset.mRmLeft.split(':').map(Number);
        const q = exam.questions[qIdx];
        if (q.config.leftItems.length <= 2) return;
        const removed = q.config.leftItems.splice(lIdx, 1)[0];
        delete q.config.correctPairs[removed.id];
        render();
      });
    });

    app.querySelectorAll('[data-m-add-right]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = exam.questions[Number(btn.dataset.mAddRight)];
        const newId = `R${Date.now().toString(36).slice(-4)}${q.config.rightItems.length + 1}`;
        q.config.rightItems.push({ id: newId, text: '' });
        render();
      });
    });

    app.querySelectorAll('[data-m-rm-right]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdx, rIdx] = btn.dataset.mRmRight.split(':').map(Number);
        const q = exam.questions[qIdx];
        if (q.config.rightItems.length <= 2) return;
        const removed = q.config.rightItems.splice(rIdx, 1)[0];
        const fallback = q.config.rightItems[0].id;
        for (const k of Object.keys(q.config.correctPairs)) {
          if (q.config.correctPairs[k] === removed.id) {
            q.config.correctPairs[k] = fallback;
          }
        }
        render();
      });
    });

    app.querySelectorAll('[data-m-pair]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const [qIdxStr, leftId] = sel.dataset.mPair.split(':');
        const q = exam.questions[Number(qIdxStr)];
        q.config.correctPairs[leftId] = sel.value === '__NONE__' ? null : sel.value;
        if (sel.value === '__NONE__') {
          q.config.allowUnmatched = true;
          render();
        }
      });
    });

    app.querySelectorAll('[data-m-flag]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const [qIdxStr, flag] = cb.dataset.mFlag.split(':');
        exam.questions[Number(qIdxStr)].config[flag] = cb.checked;
      });
    });

    app.querySelectorAll('[data-add-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        exam.questions.push(createBlankQuestion(btn.dataset.addQ, btn.dataset.preset));
        render();
      });
    });

    const topSaveBtn = document.getElementById('builder-save-top-btn');
    const bottomSaveBtn = document.getElementById('builder-save-bottom-btn');
    const saveExam = () =>
      withBusyButton(
        [topSaveBtn, bottomSaveBtn],
        async () => {
          try {
            if (exam.id) {
              await apiRequest(`/api/teacher/exams/${encodeURIComponent(exam.id)}`, {
                method: 'PUT',
                body: exam,
                auth: true,
              });
              showToast('Đã cập nhật đề thi thành công!', 'success');
            } else {
              const created = await apiRequest('/api/teacher/exams', {
                method: 'POST',
                body: exam,
                auth: true,
              });
              showToast(`Đã tạo đề thi mới (Mã: ${created.code})!`, 'success');
            }
            onSaved();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
        'Đang lưu đề...'
      );

    topSaveBtn.addEventListener('click', saveExam);
    bottomSaveBtn.addEventListener('click', saveExam);
  }

  render();
}

function openDocxImportModal(onApplyExam) {
  let parsedDraft = null;

  openModal({
    title: 'Upload đề thi từ tệp Word (.docx)',
    bodyHtml: `
      <div class="docx-dropzone">
        <div style="font-weight:700;font-size:15px;">Chọn tệp Word (.docx) chứa đề thi</div>
        <div class="toolbar-group" style="justify-content:center;">
          <label class="btn btn-primary" style="cursor:pointer;" id="docx-pick-label">
            Chọn file .docx từ máy
            <input type="file" id="docx-file-input" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden />
          </label>
          <button type="button" class="btn btn-soft" id="docx-sample-btn">Tải file Word mẫu (.docx)</button>
        </div>
        <div class="muted" style="font-size:12px;text-align:left;max-width:640px;">
          Hỗ trợ tự động nhận diện cả 3 dạng câu (<strong>Trắc nghiệm A/B/C/D</strong>, <strong>Đúng/Sai</strong>, <strong>Ghép nối Cột A – Cột B</strong>) cùng <strong>hình ảnh trong câu hỏi và đáp án</strong>. Đánh dấu đáp án đúng bằng dấu <code>*</code> trước lựa chọn (VD: <code>*B.</code>), gạch chân/tô màu đỏ, hoặc dòng <code>Đáp án: ...</code>.
        </div>
      </div>

      <div id="docx-preview-box"></div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-exit" data-modal-close>Đóng</button>
      <button type="button" class="btn btn-primary" id="docx-apply-btn" disabled>Nạp vào trình soạn đề</button>
    `,
    onMount(dialog) {
      const fileInp = dialog.querySelector('#docx-file-input');
      const pickLabel = dialog.querySelector('#docx-pick-label');
      const previewBox = dialog.querySelector('#docx-preview-box');
      const applyBtn = dialog.querySelector('#docx-apply-btn');
      const sampleBtn = dialog.querySelector('#docx-sample-btn');

      sampleBtn.addEventListener('click', () => {
        const bytes = buildSampleDocxBytes();
        const blob = new Blob([bytes], {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        });
        const u = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = u;
        a.download = 'DeThiMau_TieuHoc.docx';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(u);
      });

      fileInp.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        if (!/\.docx$/i.test(file.name)) {
          showToast('Vui lòng chọn đúng tệp định dạng .docx (Microsoft Word).', 'error');
          return;
        }
        fileInp.disabled = true;
        applyBtn.disabled = true;
        pickLabel.classList.add('is-busy');
        previewBox.innerHTML = `<div class="muted" style="padding:10px 0;">Đang đọc và phân tích đề thi từ Word...</div>`;

        try {
          const buf = await file.arrayBuffer();
          const result = await parseDocxExamBuffer(buf, { fileName: file.name });
          parsedDraft = {
            ...createBlankExam(),
            title: result.meta.title,
            code: result.meta.code,
            subject: result.meta.subject || 'Tin học Tiểu học',
            description: result.meta.description || '',
            durationMinutes: result.meta.durationMinutes ?? 15,
            questions: result.questions,
          };

          const warningsHtml =
            result.warnings.length > 0
              ? `
              <div class="review-box" style="background:var(--warning-bg);border-color:#f59e0b;color:#78350f;">
                <strong>Lưu ý kiểm tra lại sau khi nạp (${result.warnings.length}):</strong>
                <ul style="margin:6px 0 0;padding-left:18px;">
                  ${result.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}
                </ul>
              </div>
            `
              : '';

          previewBox.innerHTML = `
            <div class="card" style="background:var(--theme-tint);border-color:var(--border-strong);box-shadow:none;">
              <div style="font-weight:700;margin-bottom:6px;">Đã nhận diện đề thi: ${escapeHtml(parsedDraft.title)}</div>
              <div class="meta-chips" style="margin-bottom:8px;">
                ${parsedDraft.code ? `<span class="chip primary">Mã: ${escapeHtml(parsedDraft.code)}</span>` : ''}
                <span class="chip success">${result.stats.totalQuestions} câu hỏi</span>
                ${result.stats.singleChoiceCount > 0 ? `<span class="chip">${result.stats.singleChoiceCount} Trắc nghiệm</span>` : ''}
                ${result.stats.trueFalseCount > 0 ? `<span class="chip">${result.stats.trueFalseCount} Đúng/Sai</span>` : ''}
                ${result.stats.matchingCount > 0 ? `<span class="chip">${result.stats.matchingCount} Ghép nối</span>` : ''}
                ${result.stats.imageCount > 0 ? `<span class="chip info">${result.stats.imageCount} hình ảnh</span>` : ''}
              </div>
              <div class="muted" style="font-size:12px;">
                ${result.questions
                  .slice(0, 5)
                  .map((q, idx) => `<div>Câu ${idx + 1}: ${escapeHtml(q.prompt.slice(0, 80))}</div>`)
                  .join('')}
                ${result.questions.length > 5 ? `<div>... và ${result.questions.length - 5} câu tiếp theo</div>` : ''}
              </div>
            </div>
            ${warningsHtml}
          `;
          applyBtn.disabled = false;
        } catch (err) {
          parsedDraft = null;
          previewBox.innerHTML = `<div class="review-box" style="background:var(--danger-bg);border-color:#f87171;color:var(--danger);">${escapeHtml(err.message)}</div>`;
        } finally {
          fileInp.disabled = false;
          pickLabel.classList.remove('is-busy');
        }
      });

      applyBtn.addEventListener('click', () => {
        if (!parsedDraft) return;
        const chosen = parsedDraft;
        closeModal();
        onApplyExam(chosen);
        showToast(`Đã nạp ${chosen.questions.length} câu hỏi từ file Word!`, 'success');
      });
    },
  });
}
