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
        <button type="button" class="btn btn-secondary btn-sm" data-modal-close>Đóng</button>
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
        <button type="button" class="btn btn-secondary" data-confirm-cancel>Hủy</button>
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

/**
 * Apply theme color CSS variables dynamically for Google Forms styling.
 * @param {string} color
 */
export function applyThemeColor(color) {
  const root = document.documentElement;
  const safe = color || '#5e35b1';
  root.style.setProperty('--theme-color', safe);

  const softMap = {
    '#5e35b1': ['#ede7f6', '#f0ebf8'],
    '#1a73e8': ['#e8f0fe', '#edf3fc'],
    '#0f9d58': ['#e6f4ea', '#eaf5ee'],
    '#d93025': ['#fce8e6', '#fdf0ef'],
    '#e65100': ['#fff3e0', '#fcf3ea'],
    '#00838f': ['#e0f7fa', '#eaf6f8'],
  };
  const [soft, bg] = softMap[safe] || ['#ede7f6', '#f0ebf8'];
  root.style.setProperty('--theme-soft', soft);
  root.style.setProperty('--bg-page', bg);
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

/**
 * Resize and compress a local image file on <canvas> so it fits quickly in API & Google Sheets.
 * @param {File} file
 * @returns {Promise<string>}
 */
export async function compressImageFileToDataUrl(file) {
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

    let dataUrl = encodeAt(640, 0.78);
    if (dataUrl.length > 42000) dataUrl = encodeAt(520, 0.65);
    if (dataUrl.length > 42000) dataUrl = encodeAt(400, 0.55);
    if (dataUrl.length > 47000) {
      throw new Error('Ảnh quá lớn sau khi nén. Vui lòng chọn ảnh khác hoặc dán link ảnh.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}
