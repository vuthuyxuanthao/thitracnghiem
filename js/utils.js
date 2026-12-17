/**
 * Escape HTML special characters so theory snippets like "<stdio.h>" or "a < b"
 * render safely as text and prevent XSS.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Format ISO timestamp in Vietnamese locale.
 * @param {string} iso
 * @returns {string}
 */
export function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Format duration in seconds to readable Vietnamese text.
 * @param {number} seconds
 * @returns {string}
 */
export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins === 0) return `${rem} giây`;
  return `${mins} phút ${String(rem).padStart(2, '0')} giây`;
}

/**
 * Format countdown clock MM:SS.
 * @param {number} seconds
 * @returns {string}
 */
export function formatClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/**
 * Human-readable question type label.
 * @param {string} type
 * @returns {string}
 */
export function questionTypeLabel(type) {
  switch (type) {
    case 'single_choice':
      return 'Trắc nghiệm 1 lựa chọn';
    case 'true_false':
      return 'Đúng / Sai';
    case 'matching':
      return 'Ghép nối tương ứng';
    default:
      return type;
  }
}

/**
 * Human-readable grading status chip HTML.
 * @param {string} status
 * @returns {string}
 */
export function statusChipHtml(status) {
  switch (status) {
    case 'correct':
      return '<span class="chip success">Đúng</span>';
    case 'partial':
      return '<span class="chip warning">Đúng một phần</span>';
    case 'incorrect':
      return '<span class="chip danger">Sai</span>';
    case 'unanswered':
      return '<span class="chip">Chưa trả lời</span>';
    default:
      return `<span class="chip">${escapeHtml(status)}</span>`;
  }
}

/**
 * Display a temporary toast notification.
 * @param {string} message
 * @param {'info'|'success'|'error'} [type]
 */
export function showToast(message, type = 'info') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3200);
}

/**
 * Open a modal dialog with given title and HTML body.
 * @param {{ title: string, bodyHtml: string, footerHtml?: string, small?: boolean, onMount?: (dialog: HTMLElement) => void }} opts
 */
export function openModal({ title, bodyHtml, footerHtml = '', small = false, onMount }) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.innerHTML = `
    <div class="modal-dialog ${small ? 'modal-sm' : ''}" role="dialog" aria-modal="true">
      <div class="modal-header">
        <h3>${escapeHtml(title)}</h3>
        <button type="button" class="btn btn-exit btn-sm" data-modal-close>Đóng</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
    </div>
  `;
  root.hidden = false;

  root.querySelectorAll('[data-modal-close]').forEach((btn) => {
    btn.addEventListener('click', closeModal);
  });
  root.onclick = (e) => {
    if (e.target === root) closeModal();
  };

  if (onMount) {
    onMount(root.querySelector('.modal-dialog'));
  }
}

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.hidden = true;
  root.innerHTML = '';
}

/**
 * Promise-based confirmation modal.
 * @param {string} title
 * @param {string} message
 * @param {string} [confirmText]
 * @param {boolean} [danger]
 * @returns {Promise<boolean>}
 */
export function confirmDialog(title, message, confirmText = 'Xác nhận', danger = false) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      closeModal();
      resolve(val);
    };

    openModal({
      title,
      small: true,
      bodyHtml: `<p style="margin:0;white-space:pre-wrap;">${escapeHtml(message)}</p>`,
      footerHtml: `
        <button type="button" class="btn btn-exit" data-confirm-cancel>Hủy</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm-ok>${escapeHtml(confirmText)}</button>
      `,
      onMount(dialog) {
        dialog.querySelector('[data-confirm-cancel]').addEventListener('click', () => finish(false));
        dialog.querySelector('[data-confirm-ok]').addEventListener('click', () => finish(true));
        dialog.querySelector('[data-modal-close]').addEventListener('click', () => finish(false));
      },
    });
  });
}

export const DEFAULT_THEME_COLOR = '#0d9488';

/**
 * Normalize theme color, remapping legacy purple default (#5e35b1) to Mint Green (#0d9488).
 * @param {string} [color]
 * @returns {string}
 */
export function resolveThemeColor(color) {
  const raw = String(color || '').trim().toLowerCase();
  if (!raw || raw === '#5e35b1') {
    return DEFAULT_THEME_COLOR;
  }
  return raw;
}

function mixHexColors(hexA, hexB, weightB) {
  const parse = (h) => {
    const clean = String(h || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(clean)) return [13, 148, 136];
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  };
  const [r1, g1, b1] = parse(hexA);
  const [r2, g2, b2] = parse(hexB);
  const w = Math.max(0, Math.min(1, Number(weightB) || 0));
  const mix = (a, b) => Math.round(a * (1 - w) + b * w);
  const toHex = (n) => n.toString(16).padStart(2, '0');
  return `#${toHex(mix(r1, r2))}${toHex(mix(g1, g2))}${toHex(mix(b1, b2))}`;
}

function buildDynamicPaletteTokens(hex) {
  const clean = /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : DEFAULT_THEME_COLOR;
  const r = Number.parseInt(clean.slice(1, 3), 16);
  const g = Number.parseInt(clean.slice(3, 5), 16);
  const b = Number.parseInt(clean.slice(5, 7), 16);
  return [
    mixHexColors(clean, '#000000', 0.22),
    mixHexColors(clean, '#ffffff', 0.84),
    mixHexColors(clean, '#ffffff', 0.93),
    `rgba(${r}, ${g}, ${b}, 0.18)`,
    mixHexColors(clean, '#ffffff', 0.9),
  ];
}

/**
 * Apply theme color CSS variables dynamically for Mint Green / Google Forms styling.
 * Supports any 6-digit hex color with crisp explicit presets + programmatic derivation.
 * @param {string} color
 */
export function applyThemeColor(color) {
  const root = document.documentElement;
  const safe = resolveThemeColor(color);
  const finalHex = /^#[0-9a-f]{6}$/i.test(safe) ? safe.toLowerCase() : DEFAULT_THEME_COLOR;
  root.style.setProperty('--theme-color', finalHex);

  const paletteMap = {
    '#0d9488': ['#0f766e', '#d5f5ec', '#f0fbf8', 'rgba(13, 148, 136, 0.18)', '#e7f7f2'],
    '#10b981': ['#059669', '#d1fae5', '#ecfdf5', 'rgba(16, 185, 129, 0.18)', '#e8f8f1'],
    '#0284c7': ['#0369a1', '#e0f2fe', '#f0f9ff', 'rgba(2, 132, 199, 0.18)', '#eaf4fb'],
    '#d97706': ['#b45309', '#fef3c7', '#fffbeb', 'rgba(217, 119, 6, 0.18)', '#fbf4e8'],
    '#e11d48': ['#be123c', '#ffe4e6', '#fff1f2', 'rgba(225, 29, 72, 0.18)', '#fbecef'],
    '#6366f1': ['#4f46e5', '#e0e7ff', '#eef2ff', 'rgba(99, 102, 241, 0.18)', '#eef0fb'],
    '#1a73e8': ['#1557b0', '#e8f0fe', '#f3f7fe', 'rgba(26, 115, 232, 0.18)', '#edf3fc'],
    '#0f9d58': ['#0b8043', '#e6f4ea', '#f1f9f4', 'rgba(15, 157, 88, 0.18)', '#eaf5ee'],
    '#d93025': ['#b31412', '#fce8e6', '#fef3f2', 'rgba(217, 48, 37, 0.18)', '#fdf0ef'],
    '#e65100': ['#bf360c', '#fff3e0', '#fff9f0', 'rgba(230, 81, 0, 0.18)', '#fcf3ea'],
    '#00838f': ['#006064', '#e0f7fa', '#f0fbfc', 'rgba(0, 131, 143, 0.18)', '#eaf6f8'],
  };
  const [dark, soft, tint, ring, bg] =
    paletteMap[finalHex] || buildDynamicPaletteTokens(finalHex);
  root.style.setProperty('--theme-dark', dark);
  root.style.setProperty('--theme-soft', soft);
  root.style.setProperty('--theme-tint', tint);
  root.style.setProperty('--theme-ring', ring);
  root.style.setProperty('--bg-page', bg);
}

/**
 * Disable one or more action buttons while an async operation executes, preventing double-clicks.
 * @template T
 * @param {HTMLElement | Array<HTMLElement | null> | null} btnOrButtons
 * @param {() => Promise<T>} asyncFn
 * @param {string} [busyText]
 * @returns {Promise<T | undefined>}
 */
export async function withBusyButton(btnOrButtons, asyncFn, busyText = '') {
  const list = (Array.isArray(btnOrButtons) ? btnOrButtons : [btnOrButtons]).filter(
    (el) => el && typeof el === 'object'
  );
  if (list.some((el) => el.dataset?.busy === '1' || el.disabled)) {
    return undefined;
  }

  const snapshots = list.map((el) => ({
    el,
    html: el.innerHTML,
    disabled: Boolean(el.disabled),
  }));

  for (const { el } of snapshots) {
    el.disabled = true;
    if (el.dataset) el.dataset.busy = '1';
    el.setAttribute('aria-busy', 'true');
    el.classList.add('is-busy');
    if (busyText) {
      el.textContent = busyText;
    }
  }

  try {
    return await asyncFn();
  } finally {
    for (const { el, html, disabled } of snapshots) {
      if (busyText) {
        el.innerHTML = html;
      }
      el.classList.remove('is-busy');
      el.removeAttribute('aria-busy');
      if (el.dataset) delete el.dataset.busy;
      el.disabled = disabled;
    }
  }
}

/**
 * Draft persistence for active student exam attempts.
 */
const DRAFT_PREFIX = 'exam_draft_v1_';

export function saveExamDraft(examId, draft) {
  try {
    localStorage.setItem(`${DRAFT_PREFIX}${examId}`, JSON.stringify(draft));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadExamDraft(examId) {
  try {
    const raw = localStorage.getItem(`${DRAFT_PREFIX}${examId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearExamDraft(examId) {
  try {
    localStorage.removeItem(`${DRAFT_PREFIX}${examId}`);
  } catch {
    // Ignore
  }
}

/**
 * Generate a unique client-side attemptId for idempotent exam submissions.
 * @returns {string}
 */
export function generateAttemptId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `att-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const PENDING_PREFIX = 'exam_pending_sub_v1_';

export function savePendingSubmission(examId, payload) {
  try {
    localStorage.setItem(`${PENDING_PREFIX}${examId}`, JSON.stringify(payload));
  } catch {
    // Ignore
  }
}

export function loadPendingSubmission(examId) {
  try {
    const raw = localStorage.getItem(`${PENDING_PREFIX}${examId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearPendingSubmission(examId) {
  try {
    localStorage.removeItem(`${PENDING_PREFIX}${examId}`);
  } catch {
    // Ignore
  }
}

/**
 * Copy text to clipboard with fallback.
 * @param {string} text
 */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('Đã sao chép vào bộ nhớ tạm!', 'success');
  } catch {
    showToast('Không thể tự động sao chép, vui lòng bôi đen để copy.', 'info');
  }
}

export function isSafeImageUrl(url) {
  const s = String(url || '').trim();
  return (
    /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(s) ||
    /^(https?:\/\/|\/)/i.test(s)
  );
}

export function renderQuestionImageHtml(imageUrl) {
  const clean = String(imageUrl || '').trim();
  if (!isSafeImageUrl(clean)) return '';
  return `<div class="q-image-box"><img src="${escapeHtml(clean)}" alt="Hình minh họa" class="q-image" loading="lazy" /></div>`;
}

export function renderInlineImageHtml(imageUrl, alt = 'Hình đáp án', imgClass = 'ans-image') {
  const clean = String(imageUrl || '').trim();
  if (!isSafeImageUrl(clean)) return '';
  return `<div class="ans-image-box"><img src="${escapeHtml(clean)}" alt="${escapeHtml(alt)}" class="${escapeHtml(imgClass)}" loading="lazy" /></div>`;
}

/**
 * Resize and compress a local image file on <canvas> so it fits quickly in API & Google Sheets.
 * @param {File} file
 * @param {{ maxDim?: number, quality?: number }} [opts]
 * @returns {Promise<string>}
 */
export async function compressImageFileToDataUrl(file, opts = {}) {
  const maxDimTarget = Number(opts.maxDim) || 640;
  const qualityTarget = Number(opts.quality) || 0.78;
  if (!file || !String(file.type || '').startsWith('image/')) {
    throw new Error('Vui lòng chọn tệp hình ảnh (PNG, JPG, WebP, GIF).');
  }

  // Keep tiny GIFs/PNGs verbatim if already under 30 KB
  if (file.size <= 30 * 1024 && /^image\/(png|jpeg|gif|webp)$/i.test(file.type)) {
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Không đọc được tệp ảnh.'));
      reader.readAsDataURL(file);
    });
  }

  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Tệp ảnh không hợp lệ.'));
      el.src = bitmapUrl;
    });

    const encodeAt = (maxDim, quality) => {
      const ratio = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const w = Math.max(1, Math.round((img.width || 1) * ratio));
      const h = Math.max(1, Math.round((img.height || 1) * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', quality);
    };

    let dataUrl = encodeAt(maxDimTarget, qualityTarget);
    if (dataUrl.length > 42000) dataUrl = encodeAt(Math.min(maxDimTarget, 520), 0.65);
    if (dataUrl.length > 42000) dataUrl = encodeAt(Math.min(maxDimTarget, 400), 0.55);
    if (dataUrl.length > 47000) {
      throw new Error('Ảnh quá lớn sau khi nén. Vui lòng chọn ảnh khác hoặc dán link ảnh.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

/**
 * Distribute a teacher-specified target total score across all questions in an exam,
 * guaranteeing exact 2-decimal sum equality and positive points (<= 100 per question).
 * @param {Array<{ points?: number }>} questions
 * @param {number} targetTotal
 * @param {'equal' | 'scale'} [mode]
 * @returns {number}
 */
export function distributeExamTotalPoints(questions, targetTotal, mode = 'equal') {
  const n = Array.isArray(questions) ? questions.length : 0;
  if (n === 0) {
    throw new Error('Đề thi chưa có câu hỏi nào.');
  }

  const cleanTarget = Math.round(Number(targetTotal) * 100) / 100;
  if (!Number.isFinite(cleanTarget) || cleanTarget <= 0) {
    throw new Error('Tổng số điểm phải lớn hơn 0.');
  }

  const targetCents = Math.round(cleanTarget * 100);
  if (targetCents < n) {
    throw new Error(`Với ${n} câu hỏi, tổng điểm tối thiểu là ${(n * 0.01).toFixed(2)} điểm.`);
  }
  if (cleanTarget > n * 100) {
    throw new Error(`Mỗi câu tối đa 100 điểm (tối đa ${n * 100} điểm cho ${n} câu).`);
  }

  if (mode === 'scale') {
    const weights = questions.map((q) => (Number(q.points) > 0 ? Number(q.points) : 1));
    const totalWeight = weights.reduce((a, b) => a + b, 0) || n;
    const rawExact = weights.map((w) => (targetCents * w) / totalWeight);
    const alloc = rawExact.map((v) => Math.max(1, Math.min(10000, Math.floor(v))));
    let diff = targetCents - alloc.reduce((a, b) => a + b, 0);

    if (diff > 0) {
      const order = rawExact
        .map((v, idx) => ({ idx, frac: v - Math.floor(v) }))
        .sort((a, b) => b.frac - a.frac);
      let k = 0;
      let guard = 0;
      while (diff > 0 && guard < targetCents + n * 2) {
        const idx = order[k % n].idx;
        if (alloc[idx] < 10000) {
          alloc[idx] += 1;
          diff -= 1;
        }
        k += 1;
        guard += 1;
      }
    } else if (diff < 0) {
      const order = rawExact
        .map((v, idx) => ({ idx, frac: v - Math.floor(v) }))
        .sort((a, b) => a.frac - b.frac);
      let k = 0;
      let guard = 0;
      while (diff < 0 && guard < targetCents + n * 2) {
        const idx = order[k % n].idx;
        if (alloc[idx] > 1) {
          alloc[idx] -= 1;
          diff += 1;
        }
        k += 1;
        guard += 1;
      }
    }

    if (diff !== 0) {
      throw new Error('Không thể quy đổi theo tỉ lệ này mà vẫn giữ giới hạn <= 100 điểm/câu.');
    }

    questions.forEach((q, idx) => {
      q.points = alloc[idx] / 100;
    });
    return cleanTarget;
  }

  // Default: 'equal' distribution
  const baseCents = Math.floor(targetCents / n);
  const rem = targetCents - baseCents * n;
  questions.forEach((q, idx) => {
    q.points = (baseCents + (idx < rem ? 1 : 0)) / 100;
  });
  return cleanTarget;
}
