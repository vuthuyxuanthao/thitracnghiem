import { APP_CONFIG } from './config.js';

const TOKEN_KEY = 'exam_teacher_token';
const REQUEST_TIMEOUT_MS = 20000;

export function getTeacherToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setTeacherToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export function isGasBackend() {
  return Boolean(APP_CONFIG.GAS_WEB_APP_URL && APP_CONFIG.GAS_WEB_APP_URL.trim());
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(err) {
  if (!err) return false;
  if (err.code === 'LOCK_BUSY') return true;
  if (err.status === 429 || err.status === 502 || err.status === 503 || err.status === 504) return true;
  return Boolean(err.isNetworkError);
}

/**
 * Translate REST endpoint + method into Google Apps Script action payload.
 * @param {string} url
 * @param {string} method
 */
function mapRestToGasAction(url, method) {
  const u = new URL(url, 'http://localhost');
  const p = u.pathname;
  const sp = u.searchParams;

  if (method === 'GET' && p === '/api/health') return { action: 'health', params: {} };
  if (method === 'GET' && p === '/api/exams') return { action: 'listExams', params: {} };

  let m;
  if ((m = p.match(/^\/api\/exams\/([^/]+)$/)) && method === 'GET') {
    return {
      action: 'getExam',
      params: { codeOrId: decodeURIComponent(m[1]), studentId: sp.get('studentId') || '' },
    };
  }
  if ((m = p.match(/^\/api\/exams\/([^/]+)\/submit$/)) && method === 'POST') {
    return { action: 'submitExam', params: { codeOrId: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/submissions\/([^/]+)\/public$/)) && method === 'GET') {
    return { action: 'getPublicSubmission', params: { submissionId: decodeURIComponent(m[1]) } };
  }

  if (p === '/api/teacher/login' && method === 'POST') return { action: 'teacherLogin', params: {} };
  if (p === '/api/teacher/logout' && method === 'POST') return { action: 'teacherLogout', params: {} };
  if (p === '/api/teacher/me' && method === 'GET') return { action: 'teacherMe', params: {} };
  if (p === '/api/teacher/pin' && method === 'PUT') return { action: 'teacherChangePin', params: {} };

  if (p === '/api/teacher/classes' && method === 'GET') return { action: 'teacherListClasses', params: {} };
  if (p === '/api/teacher/classes' && method === 'POST') return { action: 'teacherCreateClass', params: {} };
  if (p === '/api/teacher/classes/open-batch' && method === 'POST') {
    return { action: 'teacherOpenClassesBatch', params: {} };
  }
  if ((m = p.match(/^\/api\/teacher\/classes\/([^/]+)$/)) && method === 'PUT') {
    return { action: 'teacherUpdateClass', params: { id: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/classes\/([^/]+)$/)) && method === 'DELETE') {
    return { action: 'teacherDeleteClass', params: { id: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/classes\/([^/]+)\/toggle$/)) && method === 'PATCH') {
    return { action: 'teacherToggleClass', params: { id: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/classes\/([^/]+)\/students$/)) && method === 'POST') {
    return { action: 'teacherAddStudents', params: { classId: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/students\/([^/]+)$/)) && method === 'PUT') {
    return { action: 'teacherUpdateStudent', params: { id: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/students\/([^/]+)$/)) && method === 'DELETE') {
    return { action: 'teacherDeleteStudent', params: { id: decodeURIComponent(m[1]) } };
  }

  if (p === '/api/teacher/exams' && method === 'GET') return { action: 'teacherListExams', params: {} };
  if (p === '/api/teacher/exams' && method === 'POST') return { action: 'teacherCreateExam', params: {} };
  if ((m = p.match(/^\/api\/teacher\/exams\/([^/]+)$/)) && method === 'GET') {
    return { action: 'teacherGetExam', params: { id: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/exams\/([^/]+)$/)) && method === 'PUT') {
    return { action: 'teacherUpdateExam', params: { id: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/exams\/([^/]+)$/)) && method === 'DELETE') {
    return { action: 'teacherDeleteExam', params: { id: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/exams\/([^/]+)\/toggle$/)) && method === 'PATCH') {
    return { action: 'teacherToggleExam', params: { id: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/exams\/([^/]+)\/duplicate$/)) && method === 'POST') {
    return { action: 'teacherDuplicateExam', params: { id: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/exams\/([^/]+)\/export$/)) && method === 'GET') {
    return {
      action: 'teacherExportExam',
      params: {
        id: decodeURIComponent(m[1]),
        format: sp.get('format') || 'csv',
        className: sp.get('class') || '',
      },
    };
  }

  if (p === '/api/teacher/submissions' && method === 'GET') {
    return {
      action: 'teacherListSubmissions',
      params: {
        examId: sp.get('examId') || '',
        class: sp.get('class') || '',
        q: sp.get('q') || '',
        sort: sp.get('sort') || 'class',
      },
    };
  }
  if (p === '/api/teacher/submissions/bulk-delete' && method === 'POST') {
    return { action: 'teacherBulkDeleteSubmissions', params: {} };
  }
  if ((m = p.match(/^\/api\/teacher\/submissions\/([^/]+)\/export$/)) && method === 'GET') {
    return {
      action: 'teacherExportSubmission',
      params: { id: decodeURIComponent(m[1]), format: sp.get('format') || 'html' },
    };
  }
  if ((m = p.match(/^\/api\/teacher\/submissions\/([^/]+)$/)) && method === 'GET') {
    return { action: 'teacherGetSubmission', params: { id: decodeURIComponent(m[1]) } };
  }
  if ((m = p.match(/^\/api\/teacher\/submissions\/([^/]+)$/)) && method === 'DELETE') {
    return { action: 'teacherDeleteSubmission', params: { id: decodeURIComponent(m[1]) } };
  }

  throw new Error(`Không hỗ trợ tuyến API: ${method} ${p}`);
}

async function singleFetchAttempt(url, options) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);

  try {
    const method = options.method || 'GET';
    if (isGasBackend()) {
      const mapped = mapRestToGasAction(url, method);
      const gasPayload = {
        action: mapped.action,
        token: options.auth ? getTeacherToken() : '',
        params: mapped.params,
        body: options.body !== undefined ? options.body : {},
      };
      // Use text/plain to prevent CORS preflight OPTIONS on Google Apps Script
      const res = await fetch(APP_CONFIG.GAS_WEB_APP_URL.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(gasPayload),
        signal: controller.signal,
      });

      const text = await res.text();
      let wrapper;
      try {
        wrapper = JSON.parse(text);
      } catch {
        const err = new Error('Phản hồi từ Google Apps Script không hợp lệ.');
        err.status = res.status;
        err.isNetworkError = true;
        throw err;
      }

      if (!wrapper.ok) {
        if (wrapper.status === 401 && options.auth) {
          setTeacherToken('');
        }
        const err = new Error(wrapper.error || `Lỗi máy chủ (${wrapper.status || 500})`);
        err.status = wrapper.status || 500;
        err.code = wrapper.code || '';
        throw err;
      }
      return wrapper.data;
    }

    const headers = {};
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.auth) {
      const token = getTeacherToken();
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }

    const res = await fetch(url, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text };
    }

    if (!res.ok) {
      if (res.status === 401 && options.auth) {
        setTeacherToken('');
      }
      const err = new Error(data?.error || `Lỗi máy chủ (${res.status})`);
      err.status = res.status;
      err.code = data?.code || '';
      throw err;
    }

    return data;
  } catch (err) {
    if (err.name === 'AbortError') {
      const timeoutErr = new Error('Kết nối máy chủ quá thời gian chờ.');
      timeoutErr.isNetworkError = true;
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    if (!err.status) {
      err.isNetworkError = true;
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

const inFlightGetRequests = new Map();

/**
 * Execute an API call with in-flight GET deduplication and automatic jittered
 * exponential-backoff retries for transient network failures or busy-lock contention.
 * @param {string} url
 * @param {{ method?: string, body?: unknown, auth?: boolean, retries?: number, timeoutMs?: number, noDedup?: boolean, onRetry?: (attempt: number, maxAttempts: number) => void }} [options]
 */
export async function apiRequest(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const dedupKey = method === 'GET' && !options.noDedup ? `${options.auth ? getTeacherToken() : 'pub'}::${url}` : '';
  if (dedupKey && inFlightGetRequests.has(dedupKey)) {
    return inFlightGetRequests.get(dedupKey);
  }

  const run = async () => {
    const maxRetries = options.retries ?? (method === 'POST' || isGasBackend() ? 4 : 2);
    const totalAttempts = maxRetries + 1;

    for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
      try {
        return await singleFetchAttempt(url, options);
      } catch (err) {
        if (attempt >= totalAttempts || !isRetryableError(err)) {
          throw err;
        }
        if (options.onRetry) {
          options.onRetry(attempt + 1, totalAttempts);
        }
        const baseMs = Math.min(4000, 650 * Math.pow(1.8, attempt - 1));
        const jitterMs = Math.floor(Math.random() * 650);
        await sleep(baseMs + jitterMs);
      }
    }
  };

  const promise = run();
  if (dedupKey) {
    inFlightGetRequests.set(dedupKey, promise);
    promise.finally(() => {
      if (inFlightGetRequests.get(dedupKey) === promise) {
        inFlightGetRequests.delete(dedupKey);
      }
    });
  }
  return promise;
}

function triggerBrowserDownload(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

/**
 * Download an authenticated export file cleanly in both Node.js and GAS modes.
 * @param {string} url
 * @param {string} fallbackName
 */
export async function downloadTeacherFile(url, fallbackName) {
  if (isGasBackend()) {
    const fileObj = await apiRequest(url, { auth: true });
    let blob;
    if (fileObj.isBase64) {
      const bin = atob(fileObj.content);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      blob = new Blob([bytes], {
        type: fileObj.mimeType || 'application/octet-stream',
      });
    } else {
      blob = new Blob([fileObj.content], {
        type: fileObj.mimeType || 'text/plain;charset=utf-8',
      });
    }
    triggerBrowserDownload(blob, fileObj.filename || fallbackName);
    return;
  }

  const token = getTeacherToken();
  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || 'Không thể tải tệp xuất dữ liệu.');
  }

  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match ? match[1] : fallbackName;

  const blob = await res.blob();
  triggerBrowserDownload(blob, filename);
}
